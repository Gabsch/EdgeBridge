// Manual loopback cookie jar. This fixture never launches Kestrel.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { bundle, call } from '../bound-state/consumer.mjs';
import { gatewayConfig, startAuthority, startWorker } from '../shared-state/harness.mjs';

const key = () => ({id:randomUUID(), material:randomBytes(32).toString('base64')});
const old = key(), next = key();
const grant = () => randomBytes(32).toString('hex');
const original = grant(), transition = grant(), final = grant();
const secrets = [old.material,next.material,original,transition,final];
const prefix = '__Host-EdgeTicket=';
const directory = 'records';
const live = [];
let port, stage = 'provision';

async function launch(promise) {
  const instance = await promise;
  live.push(instance);
  return instance;
}

function storage(tokens) {
  return launch(startAuthority({directory,tokens,port}));
}

function worker(token, keys) {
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
  const ring = JSON.stringify({application:'TicketCheck',keys});
  const deny = 'export default {fetch(){return new Response(null,{status:502})}}';
  return launch(startWorker('using W = import "/workerd/workerd.capnp";\n' +
    'const config :W.Config = (services=[' + gatewayConfig({port,token}) + ',' +
    '(name="blocked",worker=(' + settings + ',modules=[(name="deny.mjs",esModule=' + JSON.stringify(deny) + ')])),' +
    '(name="app",worker=(' + settings + ',globalOutbound="blocked",' +
    'bindings=[(name="HTTP_ORIGIN",service="gateway"),(name="TEST_RING",text=' + JSON.stringify(ring) + ')],' +
    'modules=[' + modules.join(',') + ']))],' +
    'sockets=[(name="app",address="127.0.0.1:0",http=(),service="app")]);'));
}

function noSecrets(bytes) {
  assert.ok(secrets.every(secret => !bytes.includes(secret)));
}

async function expect(host, path, status, text = '', cookie) {
  const post = path.startsWith('/issue/') || path === '/logout';
  const reply = await call(host,path,post ? 'POST' : 'GET',cookie ? {cookie} : {});
  noSecrets(JSON.stringify(reply));
  assert.equal(reply.status,status);
  assert.equal(reply.text,text);
  assert.equal(reply.headers.location,undefined);
  assert.ok(reply.headers['cache-control']?.includes('no-store'));
  const cookies = reply.headers['set-cookie'] ?? [];
  if (!post || status !== 200) {
    assert.equal(cookies.length,0);
    return;
  }
  assert.equal(cookies.length,1);
  const [pair,...attributes] = cookies[0].split(/;\s*/);
  for (const attr of ['httponly','path=/','samesite=strict','secure'])
    assert.ok(attributes.some(value => value.toLowerCase() === attr));
  assert.ok(attributes.every(attr => !/^domain=/i.test(attr)));
  if (path === '/logout') {
    assert.equal(pair,prefix);
    assert.ok(attributes.some(attr => /^expires=/i.test(attr) && Date.parse(attr.slice(8)) < Date.now()));
    return;
  }
  assert.ok(pair.startsWith(prefix) && pair.length > prefix.length && pair.length <= 4096);
  secrets.push(pair.slice(prefix.length));
  return pair;
}

const issue = (host,role) => expect(host,'/issue/' + role,200,'issued');
const accept = (host,cookie,role) => expect(host,'/private',200,role,cookie);
const reject = (host,cookie) => expect(host,'/private',401,'',cookie);
const unavailable = (host,cookie) => expect(host,'/private',503,'',cookie);

try {
  const initial = await storage([original]);
  port = initial.port;
  const first = await worker(original,[old]), peer = await worker(original,[old]);
  stage = 'anonymous';
  for (const host of [first,peer]) await reject(host);
  stage = 'independent processes and roles';
  const reader = await issue(first,'reader');
  const editor = await issue(peer,'editor');
  await expect(first,'/issue/editor',400,'',reader);
  for (const host of [first,peer]) {
    await accept(host,reader,'reader');
    await accept(host,editor,'editor');
    await expect(host,'/edit',403,'',reader);
    await expect(host,'/edit',200,'editor',editor);
    await Promise.all([
      expect(host,'/pair',200,'reader',reader),
      expect(host,'/pair',200,'editor',editor)
    ]);
  }

  stage = 'storage outage';
  await initial.stop();
  await unavailable(first,reader);
  await unavailable(peer,editor);
  await expect(first,'/issue/editor',503);
  await expect(peer,'/logout',503,'',editor);
  stage = 'storage recovery';
  const recovered = await storage([original]);
  await accept(first,reader,'reader');
  await accept(peer,editor,'editor');

  stage = 'expiration';
  const short = await issue(peer,'short');
  await accept(first,short,'short');
  await pause(4300);
  for (const host of [first,peer]) await reject(host,short);

  stage = 'sign-out and saved copy';
  await expect(first,'/logout',200,'signed out',editor);
  for (const host of [first,peer]) {
    await reject(host,editor);
    await accept(host,reader,'reader');
  }
  await peer.stop();

  // Give the overlap deployment its own temporary grant. Reusing the final
  // grant here would leave a live process with both keys authorized afterwards.
  stage = 'overlap';
  await recovered.stop();
  const overlap = await storage([original,transition]);
  const start = performance.now();
  const rolling = await worker(transition,[next,old]);
  const listen = performance.now();
  await accept(rolling,reader,'reader');
  const firstVerified = performance.now();
  const samples = [];
  for (let i=0;i<24;i++) {
    const now = performance.now();
    await accept(rolling,reader,'reader');
    samples.push(performance.now()-now);
  }
  samples.sort((a,b)=>a-b);
  const ms = x=>Math.round(x*100)/100;
  const timing = {listenMs:ms(listen-start),firstVerifiedMs:ms(firstVerified-listen),warm:samples.length,
    medianMs:ms((samples[11]+samples[12])/2),p95Ms:ms(samples[22])};
  await reject(rolling,editor);
  const fresh = await issue(rolling,'editor');
  await accept(rolling,fresh,'editor');
  await reject(first,fresh);
  await accept(first,reader,'reader');

  stage = 'remove both stale grants';
  await overlap.stop();
  const latest = await storage([final]);
  for (const stale of [first,rolling]) {
    await unavailable(stale,reader);
    await expect(stale,'/issue/editor',503);
  }
  await unavailable(rolling,fresh);
  stage = 'new key only';
  const rotated = await worker(final,[next]);
  await reject(rotated,reader);
  await reject(rotated,editor);
  await expect(rotated,'/edit',200,'editor',fresh);
  await accept(rotated,await issue(rotated,'reader'),'reader');

  stage = 'storage redaction';
  await latest.stop();
  const files = readdirSync(directory,{recursive:true,withFileTypes:true}).filter(file => file.isFile());
  assert.ok(files.length > 0);
  for (const file of files) noSecrets(readFileSync(join(file.parentPath,file.name)));
  console.log(JSON.stringify({consumer:'workerd+node',kestrel:false,peers:2,anonymous:401,
    readerEdit:403,editorEdit:200,concurrentPairs:2,outage:503,storageRestart:true,
    expiry:401,logout:'deleted',retainedCopy:401,overlap:true,staleDeploymentsDenied:2,
    staleRead:503,staleIssue:503,oldTicket:401,newTicket:200,timing}));
} catch (error) {
  const code = error?.actual;
  console.error('Stored cookie test failed at ' + stage +
    (Number.isSafeInteger(code) ? ' (' + code + ')' : ''));
  process.exitCode = 1;
} finally {
  for (const instance of live.reverse()) await instance.stop();
}
