// Manual loopback cookie jar. Raw keys, cookies, responses and exception details stay out of logs.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { bundle, call } from '../bound-state/consumer.mjs';
import { gatewayConfig, startAuthority, startFrontend, startWorker } from '../shared-state/harness.mjs';

const token = randomBytes(32).toString('hex');
const other = randomBytes(32).toString('hex');
const key = () => ({id:randomUUID(), material:randomBytes(32).toString('base64')});
const shared = key(), foreign = key();
const secrets = [token,other,shared.material,foreign.material];
const live = [];
const waitExpiry = process.argv.includes('--wait-expiry');
const name = '__Host-Session=';
let port, stage = 'provision';

async function launch(promise) {
  const instance = await promise;
  live.push(instance);
  return instance;
}

function authority() {
  return launch(startAuthority({directory:'records',tokens:[token],tenants:{other:[other]},port}));
}

async function worker(handle = shared, tenant = 'demo', failFirstWrite = false) {
  const gateway = gatewayConfig({port,token:tenant === 'demo' ? token : other,tenant});
  const manifest = JSON.parse(readFileSync(bundle + '/manifest.json','utf8'));
  const modules = manifest.files.map(({name}) => {
    assert.match(name, /^[A-Za-z0-9._-]+$/);
    const kind = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return '(name="' + name + '",' + kind + '=embed "' + bundle + '/server/' + name + '")';
  });
  modules.unshift('(name="entry.mjs",esModule=embed "entry.mjs")',
    '(name="provider.mjs",esModule=embed "provider.mjs")');
  const flags = [...new Set([...manifest.compatibilityFlags,'nodejs_compat'])];
  const settings = 'compatibilityDate="' + manifest.compatibilityDate + '",compatibilityFlags=' +
    JSON.stringify(flags);
  const ring = JSON.stringify({application:'SessionCheck',keys:[handle]});
  const deny = 'export default {fetch(){return new Response(null,{status:502})}}';
  // Fail only the first PUT per key. A silent second attempt from the
  // middleware would reach storage and become visible to the other peer.
  const fault = 'const seen = new Set(); export default {fetch(r,e){' +
    'if (r.method === "PUT" && !seen.has(r.url)) {' +
    'seen.add(r.url); return new Response(null,{status:503}) } return e.STORE.fetch(r)}}';
  const control = failFirstWrite ? '(name="fault",worker=(' + settings +
    ',bindings=[(name="STORE",service="gateway")],' +
    'modules=[(name="fault.mjs",esModule=' + JSON.stringify(fault) + ')])),' : '';
  const service = failFirstWrite ? 'fault' : 'gateway';
  return launch(startWorker('using W = import "/workerd/workerd.capnp";\n' +
    'const config :W.Config = (services=[' + gateway + ',' + control +
    '(name="blocked",worker=(' + settings + ',modules=[(name="deny.mjs",esModule=' + JSON.stringify(deny) + ')])),' +
    '(name="app",worker=(' + settings + ',globalOutbound="blocked",' +
    'bindings=[(name="HTTP_ORIGIN",service="' + service + '"),(name="TEST_RING",text=' + JSON.stringify(ring) + ')],' +
    'modules=[' + modules.join(',') + ']))],' +
    'sockets=[(name="app",address="127.0.0.1:0",http=(),service="app")]);'));
}

async function send(host, cookie, method, path) {
  const reply = await call(host,path,method,cookie ? {cookie} : {});
  assert.ok(!secrets.some(secret => JSON.stringify(reply).includes(secret)));
  assert.ok(reply.headers['cache-control']?.includes('no-store'));
  return reply;
}

async function issue(host, value) {
  const {status,text,headers} = await send(host,null,'PUT','/session/' + value);
  assert.equal(status,200);
  assert.equal(text,value);
  const cookies = headers['set-cookie'];
  assert.equal(cookies?.length,1);
  const [pair,...attributes] = cookies[0].split(/;\s*/);
  assert.ok(pair.startsWith(name) && pair.length > name.length && pair.length <= 4096);
  assert.deepEqual(attributes.map(x => x.toLowerCase()).sort(),['httponly','path=/','samesite=strict','secure']);
  secrets.push(pair.slice(name.length));
  return pair;
}

async function expect(host, cookie, status, value, method = 'GET', path = '/session') {
  const reply = await send(host,cookie,method,path);
  assert.equal(reply.status,status);
  assert.equal(reply.text,value);
  assert.equal(reply.headers['set-cookie'],undefined);
}

const read = (host,cookie,value) => expect(host,cookie,200,value);

async function checkRefresh() {
  const host = await launch(startFrontend({port,token}));
  const record = '/v1/state/control';
  async function write(version, value) {
    const reply = await call(host,record,'PUT',{'content-type':'application/json'},
      JSON.stringify({version,value,ttlMs:30000}));
    assert.equal(reply.status,200);
    return JSON.parse(reply.text);
  }
  async function refresh(status, version, ttl = 30000, body = '') {
    const headers = {'if-match':'"' + version + '"','x-state-ttl-ms':String(ttl)};
    const reply = await call(host,'/v1/refresh/control','POST',headers,body);
    assert.equal(reply.status,status);
    assert.equal(reply.text,'');
    assert.equal(reply.headers['cache-control'],'no-store');
  }
  await refresh(409,1);
  const initial = await write(0,'first');
  await refresh(400,0);
  await refresh(400,initial.version,0);
  await refresh(400,initial.version,3600001);
  await refresh(400,initial.version,30000,'unexpected');
  await refresh(204,initial.version);
  assert.deepEqual(JSON.parse((await call(host,record)).text),initial);
  const next = await write(initial.version,'second');
  await refresh(409,initial.version);
  await refresh(204,next.version,100);
  await pause(180);
  await refresh(409,next.version);
  assert.equal((await call(host,record)).status,404);
  const fresh = await write(0,'third');
  await refresh(409,next.version);
  await refresh(204,fresh.version);
  assert.deepEqual(JSON.parse((await call(host,record)).text),fresh);
  await host.stop();
}

try {
  const store = await authority();
  port = store.port;
  stage = 'conditional refresh';
  await checkRefresh();
  stage = 'Worker startup';
  const first = await worker(), peer = await worker();
  const wrongRing = await worker(foreign), otherTenant = await worker(shared,'other');
  const faulty = await worker(shared,'demo',true);
  stage = 'empty reads';
  for (const app of [first,peer,wrongRing,otherTenant,faulty]) await read(app,null,'empty');

  stage = 'explicit load and commit boundaries';
  await expect(first,null,204,'','GET','/contract');
  stage = 'failed creation must not issue a cookie';
  await expect(faulty,null,503,'','PUT','/session/rejected');

  stage = 'creation and isolation';
  const cookie = await issue(first,'initial');
  await read(peer,cookie,'initial');
  await read(wrongRing,cookie,'empty');
  await read(otherTenant,cookie,'empty');
  const separate = await issue(peer,'independent');
  assert.ok(separate !== cookie);
  await read(first,separate,'independent');
  await wrongRing.stop();
  await otherTenant.stop();

  stage = 'post-load commit failure and recovery';
  await read(faulty,cookie,'initial');
  await expect(faulty,cookie,503,'','PUT','/session/rejected');
  await read(peer,cookie,'initial');
  await expect(faulty,cookie,200,'updated','PUT','/session/updated');
  await read(first,cookie,'updated');
  await faulty.stop();

  stage = 'overlapping reads';
  await Promise.all(Array.from({length:6}, (_,i) => read(i%2 ? first : peer,cookie,'updated')));
  stage = 'overlapping writes';
  const values = ['left','right'];
  const replies = await Promise.all(values.map(v => send(first,cookie,'PUT','/race/' + v)));
  assert.deepEqual(replies.map(r => r.status).sort(),[200,409]);
  for (const reply of replies) assert.equal(reply.headers['set-cookie'],undefined);
  const winner = values[replies.findIndex(r => r.status === 200)];
  await read(peer,cookie,winner);
  await read(peer,separate,'independent');

  stage = 'fresh Worker';
  await first.stop();
  const replacement = await worker();
  await read(replacement,cookie,winner);

  stage = 'storage outage';
  await store.stop();
  await expect(peer,cookie,503,'');
  await expect(replacement,cookie,503,'','PUT','/session/offline');
  stage = 'storage recovery';
  await authority();
  await read(peer,cookie,winner);
  await read(replacement,cookie,winner);
  stage = 'clear';
  await expect(replacement,cookie,204,'','DELETE');
  await read(peer,cookie,'empty');
  if (waitExpiry) {
    stage = 'sliding expiration';
    const expiring = await issue(peer,'active');
    await pause(9000);
    await read(replacement,expiring,'active');
    await pause(9000);
    await read(peer,expiring,'active');
    stage = 'idle expiration';
    await pause(16000);
    await read(replacement,expiring,'empty');
  }
  console.log(JSON.stringify({consumer:'workerd+node',emptyReadNoCookie:true,explicitLifecycle:true,peer:true,
    differentKey:'empty',differentTenant:'empty',distinctSessions:true,concurrentReads:6,
    conditionalRefresh:true,racingWrites:[200,409],failedCreateNoCookie:true,failedCommit:503,
    workerRestart:true,offlineRead:503,offlineWrite:503,storageRestart:true,clear:204,
    slidingAndIdleExpiry:waitExpiry ? 'passed' : 'skipped'}));
} catch (error) {
  const code = error?.actual;
  console.error('Session test failed at ' + stage + (Number.isSafeInteger(code) ? ' (' + code + ')' : ''));
  process.exitCode = 1;
} finally {
  for (const instance of live.reverse()) await instance.stop();
}
