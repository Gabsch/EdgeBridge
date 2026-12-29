import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { bundle, managed, call } from '../bound-state/consumer.mjs';
import { startBackend } from './backend.mjs';

// In comparison mode record the actual SDK handshake on each fresh isolate.
// Do not set bodyTransport for the default control.
const mode = process.argv.find(arg=>arg.startsWith('--transport='))?.slice('--transport='.length);
if (mode !== undefined) assert.ok(['base64-v1','binary-v2'].includes(mode));
const front = mode && `
  import {createWorker} from './index.js';
  let selected, handshakes = 0, requests = 0;
  const app = createWorker({
    ${mode === 'binary-v2' ? "bodyTransport:'binary-v2'," : ""}
    onTransportSelected(value) { selected = value; handshakes++; }
  });
  export default {fetch(r,e,c) {
    if (new URL(r.url).pathname === '/_transport')
      return Response.json({selected, handshakes, requests});
    requests++;
    return app.fetch(r,e,c);
  }};
`;
const authority = 'authority/bin/Release/net10.0/Authority.dll';
const output = host => 'app/' + host + '/bin/Release/net10.0/';
const credential = () => randomBytes(32).toString('hex');
const root = mkdtempSync(join(tmpdir(),'eb-documents-'));
const env = {AUTH_ROOT:root, AUTH_APP:'EdgeBridge', AUTH_CLIENT:credential(),
  AUTH_CERT_PASSWORD:credential(), AUTH_ISSUER_CLIENT:credential()};
const secrets = [env.AUTH_CLIENT, env.AUTH_CERT_PASSWORD, env.AUTH_ISSUER_CLIENT];
const cookie = '__Host-Authority=';
const draft = '/documents/draft', other = '/documents/other', analyze = draft + '/analyze';
const sample = 'Synthetic résumé\nBuild 42', note = 'Synthetic brief\nRead only';
const spoof = {'x-verified-issuer':'EdgeBridge.Loopback','x-verified-audience':'EdgeBridge',
  'x-user':'editor','x-role':'Editor','x-state-tenant':'editor',authorization:'Bearer untrusted'};
const live = new Set();
const hosts = ['Kestrel','workerd','workerd+node'];
let stage = 'artifact parity', auth, backend, reader, editor;

function artifacts() {
  const api = readFileSync(output('Kestrel') + 'DocumentCheck.Api.dll');
  assert.ok(api.equals(readFileSync(output('Worker') + 'DocumentCheck.Api.dll')));
  const manifest = JSON.parse(readFileSync(bundle + '/manifest.json','utf8'));
  const hash = createHash('sha256');
  let bytes = 0, gzipBytes = 0;
  if (mode) assert.equal(manifest.entry,'index.js');
  for (const {name, bytes:size, sha256} of manifest.files) {
    assert.match(name,/^[a-zA-Z0-9._-]+$/);
    const data = readFileSync(bundle + '/server/' + name);
    if (mode) {
      assert.equal(data.length,size);
      assert.equal(createHash('sha256').update(data).digest('hex'),sha256);
    }
    hash.update(name + '\0' + data.length + '\0').update(data);
    bytes += data.length;
    gzipBytes += gzipSync(data).length;
  }
  console.log(JSON.stringify({sharedApiSha256:createHash('sha256').update(api).digest('hex'),
    apiBytes:api.length, sdkModulesSha256:hash.digest('hex'), sdkModules:manifest.files.length,
    sdkBytes:bytes, sdkGzipBytes:gzipBytes}));
}

async function native(args, settings) {
  const child = spawn('dotnet',args,{env:{...process.env,...settings},stdio:['ignore','pipe','ignore']});
  const exit = new Promise(done => child.once('close',done));
  child.once('error', () => child.stdout.destroy());
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exit;
  };
  const timeout = setTimeout(()=>child.kill('SIGKILL'),30000);
  try {
    for await (const line of createInterface({input:child.stdout})) {
      assert.match(line,/^[0-9]+$/);
      return {port:Number(line), stop};
    }
    throw Error('Missing listener');
  } catch (error) {
    await stop();
    throw error;
  } finally { clearTimeout(timeout); }
}

async function launch(promise) {
  const service = await promise;
  live.add(service);
  return service;
}

async function stop(service) {
  if (mode && service.label && service.label !== 'Kestrel') {
    assert.ok(service.confirmed.requests >= service.scopes.size && service.scopes.size > 0);
    console.log(JSON.stringify({label:service.label,...service.confirmed}));
  }
  await service.stop();
  live.delete(service);
}

async function services() {
  auth = await launch(native([authority,'serve'],env));
  backend = await launch(startBackend({directory:join(root,'records'),verifierPort:auth.port,
    verifierToken:env.AUTH_CLIENT,expectedText:[sample,note]}));
  secrets.push(backend.token);
}

async function open(label) {
  const start = performance.now();
  const host = await launch(label === 'Kestrel'
    ? native([output(label)+'Kestrel.dll'],{VERIFIER_TOKEN:env.AUTH_CLIENT, VERIFIER_PORT:String(auth.port),
        DOCUMENT_TOKEN:backend.token, DOCUMENT_PORT:String(backend.port)})
    : managed(backend.gateway,label === 'workerd+node',front));
  return Object.assign(host,{label, scopes:new Set(), listenMs:performance.now()-start});
}

async function issue(name) {
  const result = await call(auth,'/issue/' + name,'POST',{authorization:'Bearer ' + env.AUTH_ISSUER_CLIENT});
  assert.equal(result.status,200);
  assert.match(result.text,/^[A-Za-z0-9_-]{1,4096}$/);
  secrets.push(result.text);
  return cookie + result.text;
}

// Use a fresh loopback connection for every sample. The measured wall time ends
// once the full response has arrived, before the driver checks its contents.
async function check(app, ticket, method, path, status, {body, headers, text = ''} = {}) {
  const request = {...(ticket && {cookie:ticket}), ...(body !== undefined &&
    {'content-type':'text/plain; charset=utf-8','content-length':String(Buffer.byteLength(body))}), ...headers};
  const start = performance.now();
  const reply = await call(app,path,method,request,body);
  const wallMs = performance.now()-start;
  const wire = JSON.stringify(reply);
  assert.ok(!secrets.some(value=>wire.includes(value)));
  if (Array.isArray(status)) assert.ok(status.includes(reply.status));
  else assert.equal(reply.status,status);
  if (text !== null) assert.equal(reply.text,text);
  const h = reply.headers;
  assert.equal(h['cache-control'],'no-store');
  assert.equal(h['set-cookie'],undefined);
  assert.equal(h.location,undefined);
  const scope = Number(h['x-document-scope']), managedMs = Number(h['x-document-ms']);
  assert.ok(Number.isSafeInteger(scope) && scope > 0 && !app.scopes.has(scope));
  app.scopes.add(scope);
  assert.ok(Number.isFinite(managedMs) && managedMs >= 0);
  if (reply.status === 201 || (reply.status === 200 && method === 'PUT'))
    assert.match(h.etag,/^"[1-9][0-9]*"$/);
  return {status:reply.status, text:reply.text, tag:h.etag, headers:h, wallMs, managedMs};
}

async function read(app, ticket, path, text, tag, headers) {
  const reply = await check(app,ticket,'GET',path,200,{text,headers});
  assert.equal(reply.tag,tag);
  assert.match(reply.headers['content-type'],/^text\/plain\b/i);
}

const match = tag => ({'if-match':tag});
function upload(...texts) {
  const body = texts.map(text => '--Fixture\r\nContent-Disposition: form-data; name="document"; filename="draft.txt"\r\n' +
    'Content-Type: text/plain; charset=utf-8\r\n\r\n' + text + '\r\n').join('') + '--Fixture--\r\n';
  return {body,headers:{'content-type':'multipart/form-data; boundary=Fixture'}};
}
const review = (app,ticket) => check(app,ticket,'POST',analyze,200,{text:'review-required'});
const ms = n => Math.round(n*100)/100;
function distribution(samples) {
  const sorted = [...samples].sort((a,b)=>a-b);
  assert.ok(sorted.length && sorted.every(n=>Number.isFinite(n) && n>=0));
  const middle = Math.floor(sorted.length/2);
  return {median:ms((sorted[middle]+sorted[Math.floor((sorted.length-1)/2)])/2),
    p95:ms(sorted[Math.ceil(sorted.length*0.95)-1])};
}

// Wall time is primary. Managed elapsed time spans Operation construction to
// OnStarting, including nested HTTP calls. Worker clocks may advance only at
// I/O boundaries. Zero is valid. These observations cannot be summed as CPU.
async function measure(app) {
  const before = backend.stats();
  const cold = await review(app,editor);
  const warm = [];
  for (let i=0; i<24; i++) warm.push(await review(app,editor));
  const after = backend.stats();
  const [first, ...later] = after.timingsMs.slice(before.timingsMs.length);
  assert.equal(later.length,warm.length);
  assert.deepEqual(after.matches,[before.matches[0]+1+warm.length,before.matches[1]]);
  console.log(JSON.stringify({label:app.label, operation:'authenticated-analysis', listenMs:ms(app.listenMs),
    firstMs:{wall:ms(cold.wallMs),managed:ms(cold.managedMs),analyzer:ms(first)}, warm:warm.length,
    warmMs:{wall:distribution(warm.map(r=>r.wallMs)), managed:distribution(warm.map(r=>r.managedMs)),
      analyzer:distribution(later)}}));
}

async function authorization(app) {
  await check(app,null,'GET',draft,401,{headers:spoof});
  await check(app,null,'POST',other,401,{body:sample});
  await check(app,null,'POST',other,401,upload(sample));
  await check(app,null,'POST',analyze,401);
  await check(app,cookie+'invalid','GET',draft,401);
  await check(app,reader+'; '+editor,'GET',draft,401);
  await check(app,reader,'GET','/edit',403,{headers:spoof});
  await check(app,editor,'GET','/edit',200,{text:'editor'});
  await check(app,reader,'GET',draft,404,{headers:spoof});
  await check(app,reader,'POST',analyze,404,{headers:spoof});
}

async function validation(app) {
  const limit = 'ü'.repeat(512);
  for (const body of ['', ' \t\r\n', 'x\0y', Buffer.from([0xc3,0x28])])
    await check(app,editor,'POST',other,400,{body});
  await check(app,editor,'POST',other,413,{body:limit+'x'});
  await check(app,editor,'POST',other,415,{body:note,headers:{'content-type':'application/json'}});
  await check(app,editor,'POST',other,415,{body:note,headers:{'content-type':'text/plain; charset=us-ascii'}});
  await check(app,editor,'POST',other,415,{body:note,headers:{'content-encoding':'gzip'}});
  await check(app,editor,'POST',other,400,upload(sample,note));
  await check(app,editor,'POST',other,400,{...upload(note),body:'invalid'});
  await check(app,editor,'POST',other,413,upload(limit+'x'));
  await check(app,editor,'POST',other,413,upload(limit,limit));
  await check(app,editor,'POST','/documents/unknown',404,{body:note});
  await check(app,editor,'GET',other,404);
  const {tag} = await check(app,editor,'POST',other,201,upload(limit));
  await read(app,editor,other,limit,tag);
  await check(app,editor,'POST',other,409,{body:note});
  await check(app,editor,'PUT',other,428,{body:note});
  for (const bad of ['*','W/"1"','"0"','"01"','"9007199254740992"'])
    await check(app,editor,'DELETE',other,400,{headers:match(bad)});
  const next = await check(app,editor,'PUT',other,200,{body:note,headers:match(tag)});
  assert.notEqual(next.tag,tag);
  await check(app,editor,'DELETE',other,409,{headers:match(tag)});
  await read(app,editor,other,note,next.tag);
  await check(app,editor,'DELETE',other,204,{headers:match(next.tag)});
  await check(app,editor,'GET',other,404);
  await check(app,editor,'POST',other+'/analyze',404);
}

async function waitFor(ready) {
  const end = performance.now()+3000;
  while (!ready()) {
    assert.ok(performance.now()<end);
    await pause(5);
  }
}

// Wait for the origin's observed phase, then overlap a different account.
// A 499 alone does not demonstrate upstream cancellation or request isolation.
async function cancellation(app, mode, overlap) {
  const before = backend.stats();
  const aborted = mode === 'slow' ? 'abortedBeforeHeaders' : 'abortedDuringBody';
  const [timeout] = await Promise.all([
    check(app,editor,'POST',analyze+'/'+mode,499),
    (async () => {
      await waitFor(()=>backend.stats()[mode] === before[mode]+1);
      assert.deepEqual(backend.stats().matches,[before.matches[0]+1,before.matches[1]]);
      await Promise.all([review(app,reader), overlap?.()]);
      assert.equal(backend.stats().active,1);
      assert.deepEqual(backend.stats().matches,before.matches.map(count=>count+1));
    })()
  ]);
  await waitFor(()=>backend.stats()[aborted] === before[aborted]+1);
  assert.equal(backend.stats().active,0);
  await review(app,editor);
  const after = backend.stats();
  assert.equal(after.started,before.started+3);
  assert.equal(after.completed,before.completed+2);
  assert.equal(after.aborted,before.aborted+1);
  assert.deepEqual(after.matches,[before.matches[0]+2,before.matches[1]+1]);
  return ms(timeout.wallMs);
}

async function diagnostics(app, expected, suppressed = 0) {
  const reply = await check(app,reader,'GET','/diagnostics',200,{text:null});
  const snapshot = JSON.parse(reply.text);
  // Diagnostics is itself in flight. All earlier scopes must be finalized.
  const created = app.scopes.size + suppressed; // Admission failures suppress all app headers.
  assert.deepEqual(snapshot,{created,active:1,disposed:created-1,logged:created-1,
    canceledBeforeHeaders:expected,canceledDuringBody:expected});
  if (mode && app.label !== 'Kestrel') {
    const proof = await call(app,'/_transport');
    assert.equal(proof.status,200);
    app.confirmed = JSON.parse(proof.text);
    assert.deepEqual(app.confirmed, {selected:mode, handshakes:1, requests:created});
  }
  return snapshot;
}

async function exercise(app, tag) {
  stage = app.label + ' permissions';
  const count = backend.stats().started;
  await authorization(app);
  const restricted = await issue('short');
  await check(app,restricted,'GET',draft,403);
  await check(app,restricted,'POST',other,403,upload(note));
  await check(app,restricted,'POST',analyze,403);
  await check(app,restricted,'DELETE',draft,403,{headers:match(tag)});
  stage = app.label + ' validation';
  await validation(app);
  assert.equal(backend.stats().started,count);

  stage = app.label + ' isolation';
  const own = await check(app,reader,'POST',draft,201,{body:note,headers:spoof});
  await Promise.all([read(app,editor,draft,sample,tag),read(app,reader,draft,note,own.tag,spoof)]);
  await check(app,reader,'DELETE',draft,409,{headers:{...spoof,...match(tag)}});
  stage = app.label + ' cancellation before headers';
  const beforeHeaders = await cancellation(app,'slow');
  stage = app.label + ' cancellation during body';
  const duringBody = await cancellation(app,'body');
  await check(app,reader,'DELETE',draft,204,{headers:match(own.tag)});
  await check(app,reader,'GET',draft,404);
  await read(app,editor,draft,sample,tag);
  stage = app.label + ' scopes';
  const counters = await diagnostics(app,1);
  console.log(JSON.stringify({label:app.label, anonymous:401, forbidden:403, validation:[400,413,415,428],
    isolated:true, multipartBytesAccepted:1024, cancellationMs:{beforeHeaders,duringBody}, upstreamAborts:2, siblings:2, recoveries:2,
    ...counters}));
}

async function workflow(initial) {
  const clients = [];
  for (const label of hosts) {
    stage = label + ' analysis';
    const app = await open(label);
    clients.push(app);
    await measure(app);
    await exercise(app,initial.tag);
  }

  stage = 'cross-host race';
  const writers = ['Synthetic revision A','Synthetic revision B'];
  const race = await Promise.all(clients.slice(1).map((app,i)=>
    check(app,editor,'PUT',draft,[200,409],{body:writers[i],headers:match(initial.tag)})));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const winner = race.findIndex(r=>r.status===200), tag = race[winner].tag;
  assert.notEqual(tag,initial.tag);
  for (const app of clients) await read(app,editor,draft,writers[winner],tag);
  stage = 'outage';
  await stop(backend);
  for (const app of clients) {
    await check(app,editor,'GET',draft,503);
    await check(app,editor,'PUT',draft,503,{body:sample,headers:match(tag)});
    await diagnostics(app,1);
    await stop(app);
  }
  await stop(auth);

  stage = 'restart';
  await services();
  const replacements = [];
  for (const label of hosts) {
    stage = label + ' restart';
    const app = await open(label);
    replacements.push(app);
    await read(app,editor,draft,writers[winner],tag);
    await authorization(app);
    await check(app,editor,'PUT',draft,409,{body:note,headers:match(initial.tag)});
  }

  stage = 'deletion and recreation';
  await check(replacements[0],editor,'DELETE',draft,204,{headers:match(tag)});
  for (const app of replacements) await check(app,editor,'GET',draft,404);
  const recreated = await check(replacements[1],editor,'POST',draft,201,{body:sample});
  assert.notEqual(recreated.tag,tag);
  await check(replacements[2],editor,'DELETE',draft,409,{headers:match(tag)});
  await read(replacements[0],editor,draft,sample,recreated.tag);

  stage = 'revocation';
  const logout = await call(auth,'/logout','POST',{authorization:'Bearer '+env.AUTH_CLIENT},editor.slice(cookie.length));
  assert.equal(logout.status,200);
  for (const app of replacements) {
    await check(app,editor,'GET',draft,401);
    await check(app,reader,'GET',draft,404);
    await diagnostics(app,0);
  }
  if (mode) for (const app of replacements) await stop(app);
  console.log(JSON.stringify({hosts,writers:[200,409],outage:503,fullRestart:true,persisted:true,
    staleWriter:409,staleDeleteAfterRecreate:409,revoked:401,independentWorkers:'unverified',privateSites:'unverified'}));
}

try {
  artifacts();
  stage = 'authority';
  const result = spawnSync('dotnet',[authority,'prepare'],{env:{...process.env,...env},stdio:'ignore',timeout:30000});
  assert.equal(result.status,0);
  await services();
  editor = await issue('editor');
  reader = await issue('reader');

  // Use a separate seed process. All three measured listeners start fresh
  // against the same already-running services and the same stored document.
  stage = 'seed';
  const seed = await open('Kestrel');
  const initial = await check(seed,editor,'POST',draft,201,upload(sample));
  await stop(seed);
  if (process.argv[2] === '--pressure') {
    const {pressure} = await import('./pressure.mjs');
    for (const label of hosts.slice(1)) {
      stage = label + ' mixed pressure';
      const app = await open(label);
      await pressure({app, editor, reader, note, sample, check, upload, read, cancellation, diagnostics,
        measureLarge:mode && distribution});
      await stop(app);
    }
  } else await workflow(initial);
} catch (error) {
  // Errors can include tickets or response bodies. Emit only static stage labels,
  // source coordinates and numeric status/count information.
  const lines = [...(error?.stack ?? '').matchAll(/(?:pressure|verify)\.mjs:(\d+):/g)].map(match=>match[1]);
  console.error('Document check failed at ' + stage + (lines.length ? ' lines ' + lines.join(',') : '') +
    (Number.isSafeInteger(error?.actual) ? ' (' + error.actual + ')' : ''));
  process.exitCode = 1;
} finally {
  for (const host of [...live].reverse()) await stop(host);
  rmSync(root,{recursive:true,force:true});
}
