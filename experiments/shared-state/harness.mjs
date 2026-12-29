// Disposable loopback configuration. Leave JS modules and the SDK bundle untouched.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const quote = JSON.stringify;
const moduleText = name => quote(readFileSync(new URL(name, import.meta.url), 'utf8'));
const settings = 'compatibilityDate="2026-01-01", compatibilityFlags=["new_module_registry"]';
const localhost = '127.0.0.1:';

export async function startWorker(config, {cwd = process.cwd()} = {}) {
  const name = resolve(cwd, randomUUID() + '.capnp');
  writeFileSync(name, config, { flag: 'wx', mode: 0o600 });
  let child, timeout, exited;
  async function stop() {
    if (child) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  }
  try {
    // Config parse errors can include the original bindings. Do not pipe child diagnostics.
    child = spawn(process.env.WORKERD, ['serve', '--control-fd=3', name],
      {cwd, stdio: ['ignore', 'ignore', 'ignore', 'pipe']});
    exited = new Promise(done => child.once('close', done));
    child.once('error', () => child.stdio[3].destroy());
    timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
    for await (const line of createInterface({input: child.stdio[3]})) {
      const {port} = JSON.parse(line);
      if (Number.isSafeInteger(port) && port > 0) return {port, stop, pid:child.pid};
    }
    throw Error('Missing socket');
  } catch {
    await stop();
    throw Error('Local workerd failed to start');
  } finally {
    clearTimeout(timeout);
    rmSync(name, {force:true});
  }
}

function listen(service, port) {
  return '(name="http",address=' + quote(localhost + port) + ',http=(),service=' + quote(service) + ')';
}

export function startAuthority({directory, tokens = [], tenants = {}, port = 0}) {
  directory = resolve(directory);
  mkdirSync(directory, {recursive:true, mode:0o700});
  const grants = {demo: tokens, ...tenants};
  const config = 'using W = import "/workerd/workerd.capnp";\n' +
    'const config :W.Config = (services=[' +
    '(name="disk", disk=(path=' + quote(directory) + ',writable=true)),' +
    '(name="authority", worker=(' + settings + ',' +
      'modules=[(name="authority.mjs",esModule=' + moduleText('authority.mjs') + ')],' +
      'durableObjectNamespaces=[(className="Tenant",uniqueKey="edgebridge-state-v1",enableSql=true)],' +
      'durableObjectStorage=(localDisk="disk"),' +
      'bindings=[(name="GRANTS",text=' + quote(quote(grants)) + '),' +
      '(name="STATE",durableObjectNamespace=(className="Tenant"))]))],' +
    'sockets=[' + listen('authority', port) + ']);';
  return startWorker(config, {cwd:directory});
}

export function gatewayConfig({port, token, tenant = 'demo'}) {
  const bindings = ['(name="TENANT",text=' + quote(tenant) + ')'];
  if (token !== undefined) bindings.push('(name="TOKEN",text=' + quote(token) + ')');
  if (port) bindings.push('(name="AUTHORITY",service="state-authority")');
  return '(name="gateway",worker=(' + settings +
    ',modules=[(name="gateway.mjs",esModule=' + moduleText('gateway.mjs') + ')],' +
    'bindings=[' + bindings.join(',') + ']))' +
    (port ? ',(name="state-authority",external=(address=' + quote(localhost + port) + ',http=()))' : '');
}

// A separate front Worker calls the same gateway service as the managed launcher.
export function startFrontend({cwd, ...options}) {
  const forward = 'export default {fetch(r,e){return e.HTTP_ORIGIN.fetch(new Request("https://state.test"+new URL(r.url).pathname+new URL(r.url).search,r))}}';
  return startWorker('using W = import "/workerd/workerd.capnp";\n' +
    'const config :W.Config = (services=[' + gatewayConfig(options) + ',' +
    '(name="front",worker=(' + settings +
      ',bindings=[(name="HTTP_ORIGIN",service="gateway")],' +
      'modules=[(name="entry.mjs",esModule=' + quote(forward) + ')]))],' +
    'sockets=[' + listen('front', 0) + ']);', {cwd});
}
