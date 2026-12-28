import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { managed, call } from '../bound-state/consumer.mjs';

const authority = 'authority/bin/Release/net10.0/Authority.dll';
const kestrel = 'app/Kestrel/bin/Release/net10.0/Kestrel.dll';
const gateway = readFileSync(new URL('./gateway.mjs',import.meta.url),'utf8');
const credential = () => randomBytes(32).toString('hex');
const root = mkdtempSync(join(tmpdir(),'eb-verifier-'));
const env = {AUTH_ROOT:root, AUTH_APP:'EdgeBridge', AUTH_CLIENT:credential(),
  AUTH_CERT_PASSWORD:credential(), AUTH_ISSUER_CLIENT:credential()};
const secrets = [env.AUTH_CLIENT, env.AUTH_CERT_PASSWORD, env.AUTH_ISSUER_CLIENT];
const live = [];
let stage = 'prepare';
const cookie = '__Host-Authority=';

function provision(verb) {
  const cmd = spawnSync('dotnet',[authority,verb],
    {env:{...process.env,...env}, stdio:'ignore',timeout:30000});
  assert.equal(cmd.status,0);
}

async function native(args, settings) {
  const child = spawn('dotnet',args,{env:{...process.env,...settings},stdio:['ignore','pipe','ignore']});
  const exit = new Promise(done => child.once('close',done));
  child.once('error', () => child.stdout.destroy());
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exit;
  };
  live.push({stop});
  const timeout = setTimeout(()=>child.kill('SIGKILL'),30000);
  try {
    for await (const line of createInterface({input:child.stdout})) {
      assert.match(line,/^[0-9]+$/);
      return {port:Number(line), stop};
    }
    throw Error('Missing listener');
  } finally { clearTimeout(timeout); }
}
const serve = (app = env.AUTH_APP) => native([authority,'serve'],{...env, AUTH_APP:app});
function consumer({port}) {
  return native([kestrel],{VERIFIER_TOKEN:env.AUTH_CLIENT,VERIFIER_PORT:String(port)});
}
async function worker({port}, node = false, credential = env.AUTH_CLIENT) {
  assert.ok(credential !== env.AUTH_ISSUER_CLIENT);
  const token = credential === null ? '' : ',(name="TOKEN",text=' + JSON.stringify(credential) + ')';
  const services = '(name="verifier",external=(address="127.0.0.1:' + port + '",http=())),' +
    '(name="gateway",worker=(compatibilityDate="2026-01-01",compatibilityFlags=["new_module_registry"],' +
    'bindings=[(name="VERIFIER",service="verifier")' + token + '],' +
    'modules=[(name="gateway.mjs",esModule=' + JSON.stringify(gateway) + ')]))';
  const instance = await managed(services,node);
  live.push(instance);
  return instance;
}

async function issue(auth, name) {
  const result = await call(auth,'/issue/' + name,'POST',{authorization:'Bearer ' + env.AUTH_ISSUER_CLIENT});
  assert.equal(result.status,200);
  assert.match(result.text,/^[A-Za-z0-9_-]{1,4096}$/);
  secrets.push(result.text);
  return cookie + result.text;
}

async function check(instance, ticket, status, text = '', path = '/private', headers = {}) {
  const logout = path === '/logout';
  const response = await call(instance,path,logout?'POST':'GET',{...(ticket ? {cookie:ticket} : {}), ...headers});
  assert.ok(!secrets.some(value=>JSON.stringify(response).includes(value)));
  assert.equal(response.status,status);
  assert.equal(response.text,text);
  assert.equal(response.headers['cache-control'],'no-store');
  assert.ok(!response.headers.location);
  if (logout && status === 204) {
    const deletion = response.headers['set-cookie'];
    assert.equal(deletion.length,1);
    assert.ok(deletion[0].startsWith(cookie + ';'));
    assert.match(deletion[0],/expires=.*1970/i);
    assert.match(deletion[0],/; secure/i);
  } else assert.equal(response.headers['set-cookie'],undefined);
}

const ms = value => Math.round(value * 100) / 100;
async function measure(label, create, ticket) {
  const start = performance.now();
  const client = await create();
  const listen = performance.now();
  await check(client,ticket,200,'reader');
  const first = performance.now();
  const times = [];
  for (let i=0; i<24; i++) {
    const now = performance.now();
    await check(client,ticket,200,'reader');
    times.push(performance.now()-now);
  }
  times.sort((a,b)=>a-b);
  console.log(JSON.stringify({label, listenMs:ms(listen-start), firstVerifiedMs:ms(first-listen),
    warm:times.length, medianMs:ms((times[11]+times[12])/2), p95Ms:ms(times[22])}));
  return client;
}

// A deliberately misconfigured service. No secrets are recorded. Even with
// a valid service binding the application checks the expected response contract.
async function malformedService(ticket) {
  let mode, calls = 0, forwarded = false;
  const server = createServer((request, response) => {
    calls++;
    request.resume();
    if (request.headers.cookie || request.headers['x-user'] ||
        request.headers.authorization !== 'Bearer ' + env.AUTH_CLIENT) forwarded = true;
    if (mode === 'redirect') {
      response.writeHead(307,{location:'/other'});
      return response.end();
    }
    response.setHeader('x-verified-audience','EdgeBridge');
    if (mode === 'cookie') response.setHeader('set-cookie','unexpected=1');
    if (mode !== 'missing') response.setHeader('x-verified-issuer',
      mode === 'wrong' ? 'Other' : 'EdgeBridge.Loopback');
    response.end(mode === 'unknown' ? 'unrecognized' : 'editor');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    for (const app of [await consumer(server.address()),await worker(server.address())]) {
      for (mode of ['wrong','missing','unknown','redirect','cookie']) {
        const before = calls;
        await check(app,ticket,503,'','/private',{'x-user':'editor'});
        assert.equal(calls,before+1);
        assert.equal(forwarded,false);
      }
      await app.stop();
    }
  } finally {
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
  }
}

try {
  provision('prepare');
  const first = await serve(), peer = await serve();
  const reader = await issue(first,'reader'), editor = await issue(peer,'editor');
  stage = 'Kestrel validation';
  const a = await measure('Kestrel',()=>consumer(first),reader);
  stage = 'Worker validation';
  const b = await measure('workerd',()=>worker(peer),reader);
  stage = 'Worker with Node compatibility';
  const c = await measure('workerd+node',()=>worker(first,true),reader);
  const clients = [a,b,c];
  stage = 'claims and failure semantics';
  const spoof = {'x-verified-issuer':'EdgeBridge.Loopback','x-verified-audience':'EdgeBridge',
    'x-user':'editor','x-role':'Editor',authorization:'Bearer untrusted'};
  for (const app of clients) {
    await check(app,null,401,'','/private',spoof);
    await check(app,cookie+'invalid',401);
    await check(app,reader+'; '+editor,401);
    await check(app,reader,403,'','/edit',spoof);
    await check(app,editor,200,'editor','/edit');
    await check(app,editor,400,'','/logout');
    await check(app,editor,200,'editor');
    await Promise.all(Array.from({length:6},(_,i)=>
      i%2 ? check(app,reader,200,'reader') : check(app,editor,200,'editor')));
  }
  stage = 'expiry';
  const short = await issue(first,'short');
  await Promise.all(clients.map(app=>check(app,short,200,'short')));
  await pause(5200);
  for (const app of clients) await check(app,short,401);

  stage = 'logout across instances';
  await check(b,editor,204,'','/logout',{'x-local-action':'logout'});
  for (const app of clients) {
    await check(app,editor,401);
    await check(app,reader,200,'reader');
  }
  stage = 'replacement';
  await b.stop();
  const replacement = await worker(peer);
  await check(replacement,editor,401);
  await check(replacement,reader,200,'reader');
  await replacement.stop();
  stage = 'missing and rejected credentials';
  for (const bad of [null,credential(),'invalid']) {
    const app = await worker(first,false,bad);
    await check(app,reader,503);
    await app.stop();
  }
  stage = 'malformed service responses';
  await malformedService(reader);
  stage = 'wrong audience';
  const other = await serve('Different');
  const foreign = await issue(other,'editor');
  await check(c,foreign,401);
  for (const app of [await consumer(other),await worker(other)]) {
    await check(app,foreign,503);
    await app.stop();
  }
  await other.stop();
  stage = 'authority outage';
  await first.stop();
  await check(a,reader,503);
  await check(c,reader,503);
  await a.stop();
  await c.stop();
  await peer.stop();

  stage = 'key overlap';
  provision('rotate');
  const overlap = await serve(), rolling = await worker(overlap);
  const fresh = await issue(overlap,'editor');
  await check(rolling,reader,200,'reader');
  await check(rolling,fresh,200,'editor');
  await check(rolling,editor,401);
  await rolling.stop();
  await overlap.stop();
  stage = 'revocation';
  provision('revoke-old');
  const changed = await serve();
  for (const app of [await consumer(changed),await worker(changed),await worker(changed,true)]) {
    await check(app,reader,401);
    await check(app,fresh,200,'editor','/edit');
    await app.stop();
  }
  console.log(JSON.stringify({authority:'native AddCookie', consumers:3, anonymous:401, editor:200, readerEdit:403,
    expiry:401, savedCopyAfterLogout:401, replacement:true, rejectedCredentials:3,
    wrongApplication:401, wrongAudience:503, invalidResponses:10, outage:503, overlap:true, revoked:401, fresh:200}));
} catch (error) {
  const code = error?.actual;
  console.error('Bound identity check failed at ' + stage +
    (Number.isSafeInteger(code) ? ' (' + code + ')' : ''));
  process.exitCode = 1;
} finally {
  for (const host of live.reverse()) await host.stop();
  rmSync(root,{recursive:true,force:true});
}
