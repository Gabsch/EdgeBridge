import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';

const address = '127.0.0.1';
const kestrel = 'app/Kestrel/bin/Release/net10.0/Kestrel.dll';
const bundle = 'app/Worker/bin/Release/net10.0/publish/edgebridge';
const manifest = JSON.parse(readFileSync(bundle + '/manifest.json', 'utf8'));
const live = new Set();
const host = 'sample.invalid';
const prefix = '__Host-EdgeTicket=';
let stage = 'setup', operation = 'configuration';

function key() {
  return { id: randomUUID(), material: randomBytes(32).toString('base64') };
}

function ring(keys, application = 'Lab') {
  return JSON.stringify({ application, keys });
}

function configure(value) {
  const modules = manifest.files.map(({ name }) => {
    assert.match(name, /^[A-Za-z0-9._-]+$/);
    const kind = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return '(name="' + name + '", ' + kind + '=embed "' + bundle + '/server/' + name + '")';
  });
  modules.unshift('(name="entry.mjs", esModule=embed "entry.mjs")',
    '(name="provider.mjs", esModule=embed "provider.mjs")');
  const flags = [...new Set([...manifest.compatibilityFlags, 'nodejs_compat'])];
  const binding = value === undefined ? '' : '(name="TEST_RING", text=' + JSON.stringify(value) + ')';
  writeFileSync('test.capnp', 'using W = import "/workerd/workerd.capnp";\n' +
    'const config :W.Config = (services=[(name="app", worker=(' +
    'compatibilityDate="' + manifest.compatibilityDate + '",compatibilityFlags=' + JSON.stringify(flags) +
    ',bindings=[' + binding + '],modules=[' + modules.join(',') + ']))],' +
    'sockets=[(name="app",address="' + address + ':0",http=(),service="app")]);',
    { mode: 0o600, flag: 'wx' });
}

function nativeEnv(value) {
  const env = { ...process.env };
  if (value === undefined) delete env.TEST_RING;
  else env.TEST_RING = value;
  return env;
}

async function start(kind, value) {
  operation = 'start ' + kind;
  const worker = kind === 'worker';
  if (worker) configure(value);
  const child = worker
    ? spawn(process.env.WORKERD, ['serve', '--control-fd=3', 'test.capnp'],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
    : spawn('dotnet', [kestrel], { stdio: ['ignore', 'pipe', 'ignore'], env: nativeEnv(value) });
  live.add(child);
  const input = worker ? child.stdio[3] : child.stdout;
  const guard = setTimeout(() => child.kill('SIGKILL'), 15000);
  try {
    for await (const line of createInterface({ input })) {
      const port = worker ? JSON.parse(line).port : Number(line);
      if (Number.isSafeInteger(port) && port > 0) return { child, port, kind };
    }
    throw Error('Start failed');
  } finally {
    clearTimeout(guard);
    if (worker) rmSync('test.capnp', { force: true });
  }
}

async function stop({ child }) {
  if (child.exitCode === null && child.signalCode === null) {
    const done = once(child, 'close');
    child.kill('SIGKILL');
    await done;
  }
  live.delete(child);
}

// Manual loopback transport. No browser policy or TLS claims.
async function expect(instance, path, status, text, cookie, proof) {
  const { port, kind } = instance;
  const headers = { host };
  if (cookie) headers.cookie = cookie;
  if (proof) headers['x-synthetic-proof'] = proof;
  const method = path.startsWith('/issue/') || path === '/logout' ? 'POST' : 'GET';
  operation = kind + ' ' + path + ' request';
  const response = await new Promise((resolve, reject) => {
    const req = request({ host: address, port, path, headers, method, agent: false,
      signal: AbortSignal.timeout(15000) }, res => {
      const data = [];
      res.on('data', chunk => data.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode,
        cookies: res.headers['set-cookie'] ?? [], text: Buffer.concat(data).toString() }));
    });
    req.on('error', reject);
    req.end();
  });
  operation = kind + ' ' + path + ' got ' + response.status + ', expected ' + status;
  assert.equal(response.status, status);
  if (text !== null) assert.equal(response.text, text);
  if (method === 'POST' && status === 200) {
    assert.equal(response.cookies.length, 1);
    const [pair, ...attributes] = response.cookies[0].split('; ');
    assert.ok(pair.startsWith(prefix));
    for (const required of ['secure', 'httponly', 'samesite=strict', 'path=/'])
      assert.ok(attributes.some(value => value.toLowerCase() === required));
    if (path === '/logout') {
      assert.equal(pair, prefix);
      assert.ok(attributes.some(attr => /^expires=/i.test(attr) && Date.parse(attr.slice(8)) < Date.now()));
    } else {
      assert.ok(pair.length > prefix.length);
      return pair;
    }
  } else assert.equal(response.cookies.length, 0);
  if (path === '/protect') {
    assert.ok(response.text && response.text !== 'synthetic');
    return response.text;
  }
}

const issue = (instance, who) => expect(instance, '/issue/' + who, 200, 'issued');
const accept = (instance, cookie, who) => expect(instance, '/private', 200, who, cookie);
const deny = (instance, cookie) => expect(instance, '/private', 401, null, cookie);

async function verify() {
  const old = key(), next = key();
  const original = ring([old]);
  stage = 'shared ring';
  const native = await start('native', original);
  const first = await start('worker', original);
  const peer = await start('worker', original);
  await deny(native);
  await deny(first);
  const reader = await issue(native, 'reader');
  await accept(first, reader, 'reader');
  const editor = await issue(first, 'editor');
  for (const instance of [native, first, peer]) {
    await accept(instance, editor, 'editor');
    await accept(instance, reader, 'reader');
    await expect(instance, '/edit', 403, null, reader);
    await expect(instance, '/edit', 200, 'editor', editor);
    await Promise.all([
      expect(instance, '/pair', 200, 'reader', reader),
      expect(instance, '/pair', 200, 'editor', editor)
    ]);
  }
  const peerCookie = await issue(peer, 'reader');
  await accept(first, peerCookie, 'reader');
  await accept(native, peerCookie, 'reader');
  stage = 'purpose isolation';
  for (const issuer of [native, first]) {
    const proof = await expect(issuer, '/protect', 200, null);
    for (const consumer of [native, first]) {
      await expect(consumer, '/verify', 200, 'verified', undefined, proof);
      await expect(consumer, '/different-purpose', 401, null, undefined, proof);
    }
  }
  await stop(peer);
  await stop(first);
  stage = 'replacement';
  const replacement = await start('worker', original);
  await accept(replacement, editor, 'editor');
  await accept(replacement, reader, 'reader');
  await accept(native, await issue(replacement, 'reader'), 'reader');

  stage = 'expiry';
  const short = await issue(replacement, 'short');
  await accept(native, short, 'short');
  await accept(replacement, short, 'short');
  await pause(4200);
  for (const instance of [native, replacement]) {
    await deny(instance, short);
    await accept(instance, reader, 'reader');
    stage = 'logout';
    await expect(instance, '/logout', 200, 'signed out', editor);
    // SignOutAsync deletes the client cookie. It does not revoke a saved copy.
    await deny(instance);
    await accept(instance, editor, 'editor');
    stage = 'expiry';
  }

  for (const [label, config] of [
    ['other application', ring([old], 'Other')],
    ['unrelated ring', ring([key()])],
    ['different material under same id', ring([{ ...key(), id: old.id }])]
  ]) {
    stage = label;
    const isolated = await start('worker', config);
    await deny(isolated, reader);
    await deny(isolated, editor);
    const own = await issue(isolated, 'editor');
    await accept(isolated, own, 'editor');
    await deny(native, own);
    await deny(replacement, own);
    await stop(isolated);
  }

  stage = 'rotation overlap';
  const rolling = await start('worker', ring([next, old]));
  await accept(rolling, reader, 'reader');
  await accept(rolling, editor, 'editor');
  const fresh = await issue(rolling, 'editor');
  await deny(native, fresh);
  await deny(replacement, fresh);
  await stop(native);
  await stop(replacement);
  stage = 'old key removed';
  for (const kind of ['native', 'worker']) {
    const rotated = await start(kind, ring([next]));
    await deny(rotated, reader);
    await deny(rotated, editor);
    await accept(rotated, fresh, 'editor');
    await accept(rolling, await issue(rotated, 'reader'), 'reader');
    await stop(rotated);
  }
  await stop(rolling);

  for (const [label, config] of [
    ['missing', undefined], ['empty', ring([])], ['blank identity', ring([old], '')],
    ['short material', ring([{ ...old, material: 'AQ==' }])], ['duplicate id', ring([old, old])]
  ]) {
    stage = label;
    operation = 'refuse native startup';
    assert.equal(spawnSync('dotnet', [kestrel], {
      env: nativeEnv(config), stdio: 'ignore', timeout: 15000
    }).status, 78);
    const bad = await start('worker', config);
    await expect(bad, '/issue/editor', 503, '', undefined);
    await expect(bad, '/private', 503, '', editor);
    await stop(bad);
  }
  console.log(JSON.stringify({ hosts: ['Kestrel', 'workerd+node'], shared: true, peer: true,
    restart: true, concurrentPairs: 3, anonymous: 401, authorized: 200, forbidden: 403,
    expired: 401, logout: 'cookie deleted', retainedCopy: 200, otherApplication: 401,
    unrelatedRing: 401, mismatchedMaterial: 401, samePurpose: 200, otherPurpose: 401,
    rotation: 'overlap and removal', rejectedConfigurations: 5 }));
}

try {
  await verify();
} catch {
  // Never emit headers, payloads, configuration, exception details or file paths.
  console.error('Ticket verification failed during ' + stage + ' (' + operation + ')');
  process.exitCode = 1;
} finally {
  for (const child of live) await stop({ child });
  rmSync('test.capnp', { force: true });
}
