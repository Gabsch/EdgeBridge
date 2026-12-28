// Real HTTP is important here. Fetch clients may transparently decode gzip.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { gunzipSync } from 'node:zlib';

const root = process.argv[2];
const manifest = JSON.parse(readFileSync(root + '/manifest.json', 'utf8'));
const address = '127.0.0.1';
const host = 'sample.invalid';
const greeting = n => Buffer.from(JSON.stringify({message: 'a'.repeat(n)}));
const small = '{"message":"small"}';
const problems = new Map();

function send(port, path, {body, accept = 'identity', authority = host} = {}) {
  const headers = {host: authority, 'accept-encoding': accept};
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(body);
  }
  return new Promise((resolve, reject) => {
    const req = request({
      host: address, port, path, agent: false, headers,
      method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(10000)
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({
        status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks)
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function probe(port, worker) {
  async function check(path, status, options) {
    const r = await send(port, path, options);
    assert.equal(r.status, status, path + ' returned ' + r.status + ', expected ' + status);
    return r;
  }

  const allowed = await check('/hello/Check', 200, {authority: 'alternate.invalid'});
  assert.equal(allowed.headers['x-entered'], 'yes');
  const denied = await check('/hello/Check', 400, {authority: 'other.invalid'});
  assert.equal(denied.headers['x-entered'], undefined);
  for (const [path, accept] of [
    ['/dynamic', 'gzip'], ['/dynamic', 'identity'], ['/dynamic', 'gzip;q=0'], ['/asset', 'gzip']
  ]) {
    const {headers, bytes} = await check(path, 200, {accept});
    const gzip = accept === 'gzip';
    assert.equal(headers['content-encoding'], gzip ? 'gzip' : undefined, path);
    if (path === '/dynamic') assert.match(headers.vary, /\baccept-encoding\b/i);
    const decoded = gzip ? gunzipSync(bytes) : bytes;
    assert.ok(decoded.equals(greeting(4096)), path + ' failed after one client decode');
  }

  for (const [path, status] of [['/problem', 422], ['/invalid', 400]]) {
    const {headers, bytes} = await check(path, status);
    assert.match(headers['content-type'], /^application\/problem\+json\b/);
    const problem = JSON.parse(bytes);
    assert.equal(problem.status, status);
    if (path === '/invalid') assert.deepEqual(problem.errors.name, ['missing']);
    else assert.equal(problem.detail, 'No');
    if (worker) assert.deepEqual(bytes, problems.get(path), path);
    else problems.set(path, bytes);
  }

  // The Greeting JSON envelope is 14 bytes. Exercise a large write and both sides of 256 KiB.
  for (const n of [90000, 262130, 262131]) {
    const status = worker && n === 262131 ? 500 : 200;
    const {bytes} = await check('/large/' + n, status);
    if (status === 200) assert.ok(bytes.equals(greeting(n)), 'Wrong JSON for /large/' + n);
    else assert.equal(bytes.length, 0, 'Overflow leaked a partial response');
  }

  for (const path of ['/small', '/raw']) await check(path, 413, {body: small});
  assert.equal((await check('/buffer', 413, {body: small})).bytes.toString(), 'limit');
  for (const path of ['/raw', '/buffer']) {
    assert.equal((await check(path, 200, {body: 'four'})).bytes.toString(), 'read');
  }
  const completed = await check('/completion-error', worker ? 500 : 200);
  assert.equal(completed.bytes.toString(), worker ? '' : 'committed');
  if (worker) {
    assert.equal(completed.headers['x-entered'], undefined);
    const aborted = await check('/abort', 499);
    assert.equal(aborted.bytes.length, 0);
    assert.equal(aborted.headers['x-entered'], undefined);
  } else await assert.rejects(send(port, '/abort'), {code: 'ECONNRESET'});
  assert.equal((await check('/echo', 200, {body: small})).bytes.toString(), small);
}

async function run(flags) {
  const options = {timeout: 45000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'inherit', 'pipe']};
  let child;
  if (flags) {
    const modules = manifest.files.map(({name}) => {
      const type = name.endsWith('.wasm') ? 'wasm' : 'esModule';
      return `(name = "${name}", ${type} = embed "${root}/server/${name}")`;
    });
    writeFileSync('boundary.capnp', `using W = import "/workerd/workerd.capnp";
const config :W.Config = (
  services = [(name = "app", worker = (
    compatibilityDate = "${manifest.compatibilityDate}",
    compatibilityFlags = ${JSON.stringify(flags)},
    modules = [${modules.join(',\n      ')}]))],
  sockets = [(name = "http", address = "${address}:0", http = (), service = "app")]
);`);
    child = spawn(process.env.WORKERD, ['serve','--control-fd=3','boundary.capnp'], options);
  } else {
    child = spawn('dotnet', ['Kestrel/bin/Release/net10.0/Kestrel.dll','--urls','http://127.0.0.1:0'], options);
  }
  const done = once(child, 'close');
  try {
    const input = flags ? child.stdio[3] : child.stdout;
    for await (const line of createInterface({input})) {
      const port = flags ? JSON.parse(line).port : /Now listening on: http:\/\/127\.0\.0\.1:(\d+)/.exec(line)?.[1];
      if (!port) continue;
      await probe(Number(port), Boolean(flags));
      console.log('PASS SDK HTTP boundary', flags?.join(',') ?? 'Kestrel');
      return;
    }
    assert.fail('No HTTP listener');
  } finally { child.kill(); await done; }
}

await run();
await run(manifest.compatibilityFlags);
await run([...manifest.compatibilityFlags, 'nodejs_compat']);
