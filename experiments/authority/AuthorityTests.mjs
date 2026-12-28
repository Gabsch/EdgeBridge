import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';

process.umask(0o077);
const dll = resolve(process.argv[2] ?? join(import.meta.dirname, 'bin/Release/net10.0/Authority.dll'));
const secret = () => randomBytes(32).toString('hex');
const root = mkdtempSync(join(tmpdir(), 'authority-'));
const sessions = join(root, 'sessions'), ring = join(root, 'ring');
const env = { ...process.env, AUTH_ROOT: root, AUTH_APP: 'EdgeBridge',
  AUTH_CERT_PASSWORD: secret(), AUTH_CLIENT: secret(), AUTH_ISSUER_CLIENT: secret() };
const caller = 'Bearer ' + env.AUTH_CLIENT;
const issuer = { authorization: 'Bearer ' + env.AUTH_ISSUER_CLIENT };
const running = new Set();
let stage = 'prepare';

function command(verb, status = 0, overrides = {}) {
  const result = spawnSync('dotnet', [dll, verb], {
    env: { ...env, ...overrides }, stdio: 'ignore', timeout: 30000
  });
  assert.equal(result.status, status);
}

function checkRing(count) {
  const files = readdirSync(ring).filter(name => /^key-.*[.]xml$/.test(name));
  assert.equal(files.length, count);
  for (const file of files) {
    const xml = readFileSync(join(ring, file), 'utf8');
    assert.ok(xml.includes('<encryptedSecret') && xml.includes('<EncryptedData'));
    assert.ok(!xml.includes('<masterKey') && !xml.includes('<value>'));
  }
}

async function start(overrides = {}) {
  const child = spawn('dotnet', [dll, 'serve'], {
    env: { ...env, ...overrides }, stdio: ['ignore', 'pipe', 'ignore']
  });
  running.add(child);
  const guard = setTimeout(() => child.kill('SIGKILL'), 30000);
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      assert.ok(/^\d+$/.test(line) && Number(line) > 0);
      return 'http://127.0.0.1:' + line;
    }
    throw Error('No listener');
  } finally { clearTimeout(guard); }
}

async function stop() {
  await Promise.all([...running].map(async child => {
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'close');
      child.kill('SIGKILL');
      await done;
    }
    running.delete(child);
  }));
}

async function post(origin, path, status, body = '', headers = {}) {
  const response = await fetch(origin + path, { method: 'POST', body,
    headers: { authorization: caller, ...headers }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  const result = await response.text();
  assert.equal(response.status, status);
  assert.equal(response.headers.has('set-cookie'), false);
  assert.ok(response.headers.get('cache-control')?.includes('no-store'));
  const verified = path === '/verify' && status === 200;
  assert.equal(response.headers.get('x-verified-issuer'), verified ? 'EdgeBridge.Loopback' : null);
  assert.equal(response.headers.get('x-verified-audience'), verified ? 'EdgeBridge' : null);
  if (status !== 200 || path === '/logout') assert.equal(result.length, 0);
  return result;
}

async function issue(origin, name) {
  const value = await post(origin, '/issue/' + name, 200, '', issuer);
  assert.ok(/^[A-Za-z0-9_-]{1,4096}$/.test(value));
  return value;
}

async function verify(origin, ticket, name, headers) {
  const result = await post(origin, '/verify', name ? 200 : 401, ticket, headers);
  assert.equal(result, name ?? '');
}

try {
  command('serve', 78);
  command('prepare');
  command('prepare', 78);
  checkRing(1);
  assert.equal(statSync(join(root, 'disposable.pfx')).mode & 0o077, 0);
  command('serve', 78, { AUTH_CERT_PASSWORD: secret() });
  command('serve', 78, { AUTH_APP: '' });
  command('serve', 78, { AUTH_CLIENT: '' });
  command('serve', 78, { AUTH_ISSUER_CLIENT: '' });
  command('serve', 78, { AUTH_ISSUER_CLIENT: env.AUTH_CLIENT });

  stage = 'peer authorization and expiry';
  const begin = performance.now();
  const a = await start();
  const listening = performance.now();
  const old = await issue(a, 'reader');
  const issued = performance.now();
  await verify(a, old, 'reader');
  const samples = [];
  for (let i = 0; i < 32; i++) {
    const before = performance.now();
    await verify(a, old, 'reader');
    samples.push(performance.now() - before);
  }
  samples.sort((x, y) => x - y);
  const round = x => Math.round(x * 1000) / 1000;
  const milliseconds = { launch: round(listening - begin), firstIssue: round(issued - listening),
    verifyN: samples.length, p50: round((samples[15] + samples[16]) / 2), p95: round(samples[30]) };
  const [b, other] = await Promise.all([start(), start({ AUTH_APP: 'Different' })]);
  command('rotate', 78);
  await post(a, '/issue/reader', 403, '', { authorization: '' });
  await post(a, '/issue/reader', 403, '', { authorization: 'Bearer ' + secret() });
  for (const role of ['reader', 'editor', 'short']) await post(a, '/issue/' + role, 403);
  await post(a, '/verify', 403, old, issuer);
  await post(a, '/logout', 403, old, issuer);
  await post(a, '/issue/reader', 400, '', { ...issuer, cookie: 'ignored=1' });
  assert.equal(readdirSync(sessions).length, 1);
  const revoked = await issue(b, 'editor');
  await verify(b, old, 'reader', { 'x-user': 'editor', 'x-role': 'editor' });
  await verify(a, revoked, 'editor');
  await verify(other, old);
  await verify(a, await issue(other, 'editor'));
  await verify(a, '');
  await post(b, '/logout', 403, revoked, { authorization: 'Bearer ' + secret() });
  await verify(b, revoked, 'editor');
  for (const file of readdirSync(sessions)) {
    const data = readFileSync(join(sessions, file));
    assert.ok(data.length > 0 && !data.includes('EdgeBridge.Loopback') && !data.includes(old));
  }
  const short = await issue(a, 'short');
  await verify(b, short, 'short');
  await pause(5200);
  await verify(a, short);
  await verify(b, short);

  stage = 'logout and shared storage outage';
  await post(a, '/logout', 200, revoked);
  await verify(a, revoked);
  await verify(b, revoked);
  await post(b, '/logout', 401, revoked);
  renameSync(sessions, sessions + '-offline');
  await post(a, '/verify', 503, old);
  await post(b, '/issue/editor', 503, '', issuer);
  renameSync(sessions + '-offline', sessions);
  await verify(b, old, 'reader');
  await stop();

  stage = 'replacement and service credential rotation';
  const changed = { authorization: 'Bearer ' + secret() };
  const replaced = await start({ AUTH_CLIENT: changed.authorization.slice(7) });
  await post(replaced, '/verify', 403, old);
  await verify(replaced, old, 'reader', changed);
  await verify(replaced, revoked, undefined, changed);
  await stop();

  stage = 'key rotation';
  command('rotate');
  checkRing(2);
  const overlap = await start();
  await verify(overlap, old, 'reader');
  const current = await issue(overlap, 'editor');
  await verify(overlap, current, 'editor');
  command('revoke-old', 78);
  await stop();
  command('revoke-old');
  checkRing(2);
  assert.equal(readdirSync(ring).filter(name => name.startsWith('revocation-')).length, 1);
  for (const peer of await Promise.all([start(), start()])) {
    await verify(peer, old);
    await verify(peer, current, 'editor');
  }
  await stop();
  console.log(JSON.stringify({ authority: 'Kestrel', protectedRing: true, protectedSessionStore: true,
    verifierCanIssue: false, issuerCanVerify: false, milliseconds,
    peers: 2, differentApplication: 401, clientDenied: 403, expired: 401, retainedAfterLogout: 401,
    missingStore: 503, restart: true, clientRotation: true, keyOverlap: true, oldRevoked: 401, current: 200 }));
} catch {
  // A test assertion error may include sensitive input. Only name the stage.
  console.error('Authority check failed during ' + stage);
  process.exitCode = 1;
} finally {
  await stop();
  rmSync(root, { force: true, recursive: true });
}
