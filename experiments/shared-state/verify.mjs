// Local workerd only. The driver logs fixed scenario names and counts.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { startAuthority, startFrontend } from './harness.mjs';

process.env.WORKERD ??= join(import.meta.dirname,'../../eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd');

const cwd = mkdtempSync(join(tmpdir(), 'edgebridge-storage-'));
const directory = join(cwd,'records');
const tokens = Array.from({length:4}, () => randomBytes(32).toString('hex'));
const [first, second, other, unknown] = tokens;
const tenants = {other:[other]};
const clients = [];
const session = '/v1/state/session', quota = '/v1/quota/session';
let authority, stage = 'configure';

async function start(token, tenant = 'demo', port = authority.port) {
  const instance = await startFrontend({cwd, token, tenant, port});
  clients.push(instance);
  return instance;
}

function noSecrets(bytes) {
  assert.ok(tokens.every(token => !bytes.includes(token)));
}

async function call(host, path, init = {}) {
  const res = await fetch('http://127.0.0.1:' + host.port + path, {
    ...init, redirect:'error', signal:AbortSignal.timeout(10000)
  });
  const str = await res.text();
  noSecrets(str);
  noSecrets(JSON.stringify([...res.headers]));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.has('set-cookie'), false);
  if (res.status !== 200) assert.equal(str,'');
  return {status:res.status, body:str ? JSON.parse(str) : null};
}

async function expect(status, ...args) {
  const reply = await call(...args);
  assert.equal(reply.status, status);
  return reply.body;
}

function put(version, value, ttlMs = 3600000) {
  return {method:'PUT', headers:{'content-type':'application/json'},
    body:JSON.stringify({version, value, ttlMs})};
}

const remove = version => ({method:'DELETE', headers:{'if-match':'"' + version + '"'}});
const consume = {method:'POST'};

async function main() {
  authority = await startAuthority({directory, tokens:[first], tenants});
  const port = authority.port;
  const a = await start(first), b = await start(first), alt = await start(other,'other');
  const next = await start(second);
  stage = 'binding';
  await expect(503, await start(undefined), session);
  await expect(503, await start(first, 'demo', 0), session);
  await expect(503, await start('invalid'), session);
  await expect(403, await start(unknown), session);
  await expect(403, next, session);
  await expect(403, await start(first, 'other'), session);
  await expect(403, a, session, {headers:{authorization:'Bearer ' + other}});
  await expect(403, a, session, {headers:{'x-state-tenant':'other'}});
  await expect(403, authority, session);
  await expect(403, authority, session, {headers:{authorization:'Bearer ' + other,'x-state-tenant':'demo'}});

  stage = 'validation';
  await expect(400, a, session + '?tenant=other');
  await expect(400, a, session + '/unexpected');
  await expect(400, a, session, put(0,'invalid',0));
  await expect(400, a, session, put(0,'invalid',3600001));
  await expect(400, a, session, put(-1,'invalid'));
  await expect(400, a, session, put(0,'ü'.repeat(513)));
  await expect(413, a, session, put(0,'a'.repeat(4096)));
  await expect(400, a, session, {...put(0,'x'),body:'{'});
  await expect(400, a, session, {...put(0,'x'),body:'{"version":1,"version":0,"value":"x","ttlMs":50}'});
  await expect(400, a, session, put(0,'\ud800'));
  await expect(400, a, session, {...put(0,'x'),headers:{}});
  await expect(400, a, session, {method:'DELETE'});
  await expect(400, a, quota, {...consume,body:'override'});
  await expect(404, a, session);
  await expect(404, b, session, remove(1));

  stage = 'cross-process compare and swap';
  const base = await expect(200, a, session, put(0,'draft: "open"'));
  assert.ok(Number.isSafeInteger(base.version) && base.version > 0);
  assert.deepEqual(await expect(200, b, session), base);
  const clientsForRace = [a,b];
  const writes = await Promise.all(Array.from({length:16}, (_,i) =>
    call(clientsForRace[i%2], session, put(base.version,'writer-' + i))));
  assert.equal(writes.filter(x => x.status === 409).length,15);
  const winner = writes.findIndex(x => x.status === 200);
  assert.ok(winner >= 0);
  const committed = writes[winner].body;
  assert.equal(committed.value, 'writer-' + winner);
  assert.ok(committed.version > base.version);
  for (const host of [a,b]) assert.deepEqual(await expect(200,host,session), committed);
  await expect(409, a, session, remove(base.version));
  await expect(409, a, session, put(0,'stale'));

  stage = 'tenant isolation';
  await expect(404, alt, session);
  const isolated = await expect(200, alt, session, put(0,'isolated'));
  assert.deepEqual(await expect(200,a,session,{headers:{'x-forwarded-host':'other',cookie:'tenant=other'}}), committed);

  stage = 'expiry, invalidation and recreation';
  const cache = '/v1/state/cache';
  const stale = await expect(200, a, cache, put(0,'old',100));
  await pause(180);
  await expect(404, b, cache);
  await expect(409, b, cache, put(stale.version,'late'));
  const current = await expect(200, b, cache, put(0,'fresh'));
  assert.ok(current.version > stale.version);
  await expect(204, a, cache, remove(current.version));
  await expect(404, b, cache);
  const recreated = await expect(200, b, cache, put(0,'ü'.repeat(512)));
  assert.ok(recreated.version > current.version);
  await expect(409, a, cache, remove(current.version));
  assert.deepEqual(await expect(200,a,cache), recreated);

  stage = 'atomic quota';
  const permits = await Promise.all(Array.from({length:20}, (_,i) =>
    call(clientsForRace[i%2], quota, consume)));
  assert.deepEqual(permits.filter(r => r.status === 200).map(r => r.body.remaining).sort(),[0,1,2,3,4]);
  assert.equal(permits.filter(x => x.status === 429).length,15);
  assert.equal((await expect(200,alt,quota,consume)).remaining,4);

  stage = 'restart and outage';
  await a.stop();
  const replacement = await start(first);
  assert.deepEqual(await expect(200,replacement,session), committed);
  await authority.stop();
  await expect(503, b, session);
  await expect(503, b, session, put(committed.version,'offline'));
  await expect(503, b, quota, consume);
  authority = await startAuthority({directory,port,tokens:[first,second],tenants});
  await expect(429, replacement, quota, consume);
  for (const host of [replacement,b,next]) assert.deepEqual(await expect(200,host,session), committed);
  assert.deepEqual(await expect(200,alt,session), isolated);

  stage = 'rotation';
  const rotated = await expect(200, next, session, put(committed.version,'renewed'));
  assert.deepEqual(await expect(200,b,session), rotated);
  await authority.stop();
  authority = await startAuthority({directory,port,tokens:[second],tenants});
  await expect(403, b, session);
  await expect(403, b, session, put(rotated.version,'revoked'));
  assert.deepEqual(await expect(200,next,session), rotated);
  const waitWindow = process.argv.includes('--wait-window');
  if (waitWindow) {
    stage = 'quota reset';
    await pause(30100);
    assert.equal((await expect(200,next,quota,consume)).remaining,4);
  }
  await authority.stop();

  stage = 'invalid authority configuration';
  for (const config of [{tokens:[]},{tokens:[second],tenants:{other:[second]}}]) {
    authority = await startAuthority({directory,port,...config});
    await expect(503, next, session);
    await authority.stop();
  }
  stage = 'disk';
  const files = readdirSync(directory,{recursive:true,withFileTypes:true}).filter(f => f.isFile());
  assert.ok(files.length > 0);
  assert.ok(files.every(f => !f.name.endsWith('.capnp')));
  for (const file of files) noSecrets(readFileSync(join(file.parentPath,file.name)));
  assert.ok(readdirSync(cwd).every(name => !name.endsWith('.capnp')));
  return {authority:'workerd-sqlite',writers:writes.length,committed:1,conflicts:15,
    quotaAttempts:permits.length,permits:5,denied:15,tenantIsolation:true,
    expiry:true,invalidation:true,recreation:true,restart:true,outage:503,rotated:true,revoked:403,
    quotaReset:waitWindow ? 'passed' : 'skipped'};
}

try {
  const result = await main();
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(JSON.stringify({stage,failed:error.code ?? error.name}));
  process.exitCode = 1;
} finally {
  await Promise.all(clients.map(host => host.stop()));
  await authority?.stop();
  rmSync(cwd,{recursive:true,force:true});
}
