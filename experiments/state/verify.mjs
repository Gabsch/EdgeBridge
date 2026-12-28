import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createInterface } from 'node:readline';

const address = '127.0.0.1';
const kestrel = '../app/Kestrel/bin/Release/net10.0/Kestrel.dll';
const bundle = 'app/Worker/bin/Release/net10.0/publish/edgebridge';
const manifest = JSON.parse(readFileSync(bundle + '/manifest.json', 'utf8'));
const secrets = mkdtempSync('private-');
const live = new Set();
let stage = 'setup';

function configure(flags) {
  const modules = manifest.files.map(({ name }) => {
    assert.match(name, /^[A-Za-z0-9._-]+$/);
    const type = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return `(name="${name}", ${type}=embed "${bundle}/server/${name}")`;
  });
  const settings = `compatibilityDate="${manifest.compatibilityDate}", compatibilityFlags=${JSON.stringify(flags)}`;
  writeFileSync('test.capnp', `using W = import "/workerd/workerd.capnp";
    const config :W.Config = (services=[(name="app", worker=(${settings},modules=[${modules.join(',')}]))],
      sockets=[(name="app", address="${address}:0", http=(), service="app")]);`);
}

function client(port) {
  return (path, cookie) => new Promise((resolve, reject) => {
    const headers = { host: 'sample.invalid' };
    if (cookie) headers.cookie = cookie;
    const req = request({ host: address, port, path, agent: false, headers,
      method: path === '/issue' ? 'POST' : 'GET', signal: AbortSignal.timeout(15000)
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({
        status: res.statusCode, cookies: res.headers['set-cookie'] ?? [], text: Buffer.concat(chunks).toString()
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function start(flags, directory = 'shared', identity = 'LifetimeCheck') {
  if (flags) configure(flags);
  const child = flags
    ? spawn(process.env.WORKERD, ['serve', '--control-fd=3', 'test.capnp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
    : spawn('dotnet', [kestrel, directory, identity], { cwd: secrets, stdio: ['ignore', 'pipe', 'ignore'] });
  live.add(child);
  const input = flags ? child.stdio[3] : child.stdout;
  const guard = setTimeout(() => child.kill('SIGKILL'), 15000);
  try {
    for await (const line of createInterface({ input })) {
      const port = flags ? JSON.parse(line).port : Number(line);
      if (Number.isSafeInteger(port) && port > 0) return { child, send: client(port) };
    }
    throw Error('Start failed');
  } finally { clearTimeout(guard); }
}

async function stop({ child }, graceful = false) {
  if (graceful) assert.ok(child.exitCode === null && child.signalCode === null);
  if (child.exitCode === null && child.signalCode === null) {
    const done = once(child, 'close');
    const guard = setTimeout(() => child.kill('SIGKILL'), 12000);
    try {
      child.kill(graceful ? 'SIGTERM' : 'SIGKILL');
      const [code] = await done;
      if (graceful) assert.equal(code, 0);
    } finally { clearTimeout(guard); }
  }
  live.delete(child);
}

async function expect(instance, path, status, text, cookie) {
  stage = path;
  const response = await instance.send(path, cookie);
  stage += ' ' + response.status;
  assert.equal(response.status, status);
  if (text !== null) assert.equal(response.text, text);
  if (path !== '/issue' || status !== 200) assert.equal(response.cookies.length, 0);
  return response;
}

async function fresh(instance, worker = false) {
  await expect(instance, '/public/state', 200, '1/0/1/1/1');
  await expect(instance, '/public/limit', 200, 'admitted');
  await expect(instance, '/public/limit', 429, null);
  if (!worker) await expect(instance, '/private', 401, null);
  await expect(instance, '/public/state', 200, '1/0/2/2/2');
}

async function issue(instance) {
  await expect(instance, '/public/protection', 200, 'ok');
  const { cookies } = await expect(instance, '/issue', 200, 'issued');
  assert.equal(cookies.length, 1);
  const [pair, ...attributes] = cookies[0].split('; ');
  assert.ok(/^__Host-EdgeProbe=.+$/.test(pair));
  for (const required of ['secure', 'httponly', 'samesite=strict', 'path=/'])
    assert.ok(attributes.some(value => value.toLowerCase() === required));
  await expect(instance, '/private', 200, 'accepted', pair);
  return pair;
}

async function native() {
  const setup = (...args) => spawnSync('dotnet', [kestrel, ...args], { cwd: secrets, stdio: 'ignore', timeout: 20000 }).status;
  mkdirSync(secrets + '/shared');
  mkdirSync(secrets + '/separate');
  assert.equal(setup('shared', 'LifetimeCheck'), 78);
  assert.equal(setup('prepare'), 0);
  assert.equal(setup('absent', 'LifetimeCheck'), 78);
  assert.equal(setup('shared', ''), 78);

  const first = await start();
  await fresh(first);
  const pass = await issue(first);
  const keys = readdirSync(secrets + '/shared').filter(s => s.endsWith('.xml'));
  assert.ok(keys.length > 0);
  for (const file of keys) {
    const record = readFileSync(secrets + '/shared/' + file, 'utf8');
    assert.ok(record.includes('encryptedSecret') && !record.includes('<masterKey'));
  }

  const shared = await start();
  await expect(shared, '/private', 200, 'accepted', pass);
  await fresh(shared);
  const second = await issue(shared);
  await expect(first, '/private', 200, 'accepted', second);
  await stop(first);
  await stop(shared, true);

  for (const [ring, identity, status] of [
    ['shared', 'LifetimeCheck', 200], ['shared', 'Unrelated', 401], ['separate', 'LifetimeCheck', 401]
  ]) {
    const instance = await start(null, ring, identity);
    await expect(instance, '/private', status, status === 200 ? 'accepted' : null, pass);
    await fresh(instance);
    await issue(instance);
    await stop(instance);
  }
  console.log(JSON.stringify({ host: 'Kestrel', warm: 200, shared: 200, restart: 200, separate: 401,
    otherApplication: 401, missing: 'refused', protectedRing: true, localState: 'reset', gracefulStop: true }));
  return pass;
}

async function worker(flags, host, foreign) {
  async function check(instance) {
    // The first request on every isolate carries a genuine Kestrel cookie.
    await expect(instance, '/private', 503, 'aes-unavailable', foreign);
    await fresh(instance, true);
    for (const [path, cookie] of [
      ['/public/protection'], ['/issue'], ['/private'], ['/private', foreign]
    ]) await expect(instance, path, 503, 'aes-unavailable', cookie);
    await expect(instance, '/public/state', 200, '1/0/3/3/3');
  }
  const first = await start(flags);
  await check(first);
  const next = await start(flags);
  await check(next);
  await expect(first, '/private', 503, 'aes-unavailable', foreign);
  await expect(first, '/public/state', 200, '1/0/4/4/4');
  await stop(first);
  await stop(next);
  const replacement = await start(flags);
  await check(replacement);
  await stop(replacement);
  console.log(JSON.stringify({ host, provider: 'AES unsupported', issued: 0, anonymous: 503, fresh: 503,
    warm: 503, peer: 503, restart: 503, localState: 'reset' }));
}

try {
  const pass = await native();
  await worker(manifest.compatibilityFlags, 'workerd', pass);
  await worker([...manifest.compatibilityFlags, 'nodejs_compat'], 'workerd+node', pass);
} catch {
  // Deliberately omit headers, message text, details and paths.
  console.error('State verification failed at ' + stage);
  process.exitCode = 1;
} finally {
  for (const child of live) await stop({ child });
  rmSync(secrets, {recursive:true, force:true});
}
