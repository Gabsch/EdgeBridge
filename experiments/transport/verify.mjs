import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createConnection } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { buffers } from '../hosting/buffers.mjs';
import { verifyInbound } from '../hosting/verify-inbound.mjs';

const port = Number(process.argv[2]), mode = process.argv[3];
const address = {host:'127.0.0.1', port};
const lazy = mode === 'lazy';
function send(path, body, extra = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host:'sample.invalid', 'accept-encoding':'identity', ...extra };
    const chunked = headers['transfer-encoding'] === 'chunked';
    if (body && !chunked) headers['content-length'] = body.length;
    const req = request({
      ...address, path, headers, method:body ? 'POST' : 'GET', agent:false, signal:AbortSignal.timeout(20000)
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        resolve({status:res.statusCode, headers:res.headers, bytes, text:bytes.toString()});
      });
    });
    req.on('error', reject);
    if (chunked) {
      req.write(body.subarray(0, 1000));
      req.end(body.subarray(1000));
    } else req.end(body);
  });
}

const pressure = await buffers(send);
const inbound = await verifyInbound(send, {worker:true, port});
async function metrics() {
  const result = await send('/_metrics');
  assert.equal(result.status, 200);
  return JSON.parse(result.text);
}

async function drained() {
  for (let i = 0; i < 100; ++i) {
    const row = await metrics();
    const live = row.managed.slice(0, 4);
    if (live.every(n => n === 0)) return row;
    if (i === 99) assert.deepEqual(live, [0, 0, 0, 0]);
    await pause(20);
  }
}

function bytes(length, seed = 0) {
  const data = Buffer.alloc(length);
  for (let i = 0; i < length; ++i) data[i] = (i + seed) % 256;
  return data;
}

let checked = 0;
async function check(path, body, status, expected, headers) {
  const result = await send(path, body, headers);
  assert.equal(result.status, status, mode + ' ' + path + ' ' + body?.length + ' HTTP ' + result.status);
  if (status === 200) {
    assert.equal(result.headers['x-probe'], 'exact');
    assert.equal(result.headers['content-type'], 'application/octet-stream');
    assert.ok(result.bytes.equals(expected), 'binary payload mismatch');
  } else {
    assert.equal(result.headers['x-probe'], undefined);
    assert.equal(result.bytes.length, 0);
  }
  ++checked;
}

for (const n of [0, 1, 2, 3, 257, 65535, 65536, 65537]) {
  const input = bytes(n, 255);
  await check('/bytes', input, n > 65536 ? 413 : 200, input);
}
for (const n of [262144, 262145, 262144])
  await check('/get/' + n, null, n > 262144 ? 500 : 200, bytes(n));
for (const n of [65536, 65537]) {
  const input = bytes(n);
  await check('/bytes', input, n > 65536 ? 413 : 200, input, {'transfer-encoding':'chunked'});
}
const upload = bytes(61440);
const before = await drained();
await check('/deny', upload, 401);
await check('/tiny', upload, 413);
const after = await drained();
assert.equal(after.pulled - before.pulled, lazy ? 0 : upload.length * 2);
assert.equal(after.unread - before.unread, lazy ? 2 : 0);
assert.equal((await send('/bytes', upload, {host:'other.invalid'})).status, 400);
const host = await drained();
assert.equal(host.pulled - after.pulled, lazy ? 0 : upload.length);
await check('/parallel', upload, 200, upload);
if (lazy) {
  const cutoff = createConnection(address);
  try {
    await once(cutoff, 'connect', {signal:AbortSignal.timeout(5000)});
    const result = once(cutoff, 'data', {signal:AbortSignal.timeout(4000)});
    cutoff.write('POST /cancel-read HTTP/1.1\r\nHost: sample.invalid\r\nContent-Length: 65536\r\n\r\n');
    cutoff.write(bytes(8192));
    const [reply] = await result;
    assert.match(reply.toString(), /^HTTP\/1\.1 408 /);
    await drained();
  } finally { cutoff.destroy(); }
}

await Promise.all(Array.from({length:8}, (_, i) => {
  const input = bytes(61440 + i, 17 + i);
  return i === 4 ? check('/abort', input, 499) : check('/overlap', input, 200, input);
}));
await drained();

// Break an upload during the pull, while an independent request can still finish.
const start = await metrics();
const socket = createConnection(address);
try {
  await once(socket, 'connect', {signal:AbortSignal.timeout(5000)});
  socket.write('POST /bytes HTTP/1.1\r\nHost: sample.invalid\r\nContent-Length: 65536\r\n\r\n');
  socket.write(bytes(8192));
  for (let attempt = 0; ; ++attempt) {
    const row = await metrics();
    if (row.pulled > start.pulled && (!lazy || row.pulls > start.pulls)) break;
    assert.ok(attempt < 100, 'partial upload did not start');
    await pause(20);
  }
  await check('/bytes', upload, 200, upload);
  socket.resetAndDestroy();
} finally { socket.destroy(); }
await drained();
await check('/bytes', upload, 200, upload);
const end = await drained();
console.log(JSON.stringify({mode, pressure, inbound, checked, canceledRead:lazy, hostRejectionBytes:host.pulled - after.pulled,
  deniedAndLimitedBytes:after.pulled - before.pulled,
  hostRejected:true, resetDuringUpload:true, final:end.managed.slice(0, 5)}));
