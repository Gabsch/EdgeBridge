import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

const multipart = 'multipart/form-data; boundary=EdgeBoundary';
const limit = 65536, threshold = 4096, pauseAt = 16384;
const head = Buffer.from('--EdgeBoundary\r\nContent-Disposition: form-data; name="document"; filename="synthetic.bin"\r\nContent-Type: application/octet-stream\r\n\r\n');
const tail = Buffer.from('\r\n--EdgeBoundary--\r\n');
const envelope = head.length + tail.length;
function file(size, seed) {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = (i + seed) % 251;
  return Buffer.concat([head, bytes, tail]);
}

export async function verifyInbound(send, { worker, port }) {
  // A second listener can share the previous listener's isolate.
  async function counts() {
    const { status, text } = await send('/counts');
    assert.equal(status, 200);
    assert.match(text, /^\d+( \d+){8}$/);
    return text.split(' ').map(Number);
  }
  const baseline = await counts();
  assert.deepEqual(baseline, [baseline[0], baseline[0], baseline[0], baseline[3], baseline[4], 0, 0, 0, 0]);
  let requests = 0, admitted = 0, executed = 0, aborted = 0;
  async function verify(held = 0) {
    const expected = [admitted, admitted - held, admitted - held, executed, aborted,
      held, held * threshold, held * pauseAt, held];
    for (let attempt = 0; attempt < 80; attempt++) {
      const row = (await counts()).map((n, i) => n - baseline[i]);
      if (row.every((value, i) => value === expected[i])) return row;
      if (attempt === 79) assert.deepEqual(row, expected);
      await pause(15);
    }
  }

  const gzip = { 'content-encoding': 'gzip', 'content-type': 'application/json' };
  const compressed = size => {
    const data = Buffer.from(JSON.stringify({ message: 'a'.repeat(size - 14) }));
    assert.equal(data.length, size);
    return gzipSync(data);
  };
  const exact = compressed(32768), over = compressed(32769);
  assert.equal(exact.length, over.length);
  assert.ok(exact.length < 128);
  const damaged = Buffer.from(exact);
  damaged[0] = 0;
  const badCrc = Buffer.from(exact);
  badCrc[badCrc.length - 8] ^= 1;
  for (const [path, body, status] of [
    ['/json', exact, 200], ['/json', over, 413], ['/json', damaged, 400],
    ['/json', badCrc, 400], ['/without', exact, 400]
  ]) {
    const result = await send(path, body, gzip);
    assert.equal(result.status, status);
    if (status === 200) {
      assert.equal(result.text, 'json 32754');
      executed++;
    }
    requests++;
    admitted++;
    // Count at handler entry, including failures during the handler itself.
    await verify();
  }

  const maxFile = limit - envelope;
  const samples = {};
  async function upload(route, size, seed) {
    const body = file(size, seed);
    const result = await send('/' + route + '/' + seed, body, { 'content-type': multipart });
    requests++;
    const rejected = worker && body.length > limit;
    const expected = rejected ? 413 : route === 'rewind' && body.length > limit ? 422 : 200;
    assert.equal(result.status, expected);
    if (!rejected) admitted++;
    if (expected === 200) {
      executed++;
      const sample = checkFile(result.text, route, size);
      if (size === maxFile) samples[route] = sample;
    }
    await verify();
  }
  function checkFile(text, route, size) {
    assert.match(text, /^\d+( \d+){3}$/);
    const [length, spillBytes, probeBuffer, allocated] = text.split(' ').map(Number);
    const buffered = route === 'upload' ? size : size + envelope;
    assert.equal(length, size);
    assert.equal(spillBytes, buffered > threshold ? buffered : 0);
    assert.equal(probeBuffer, threshold);
    assert.ok(allocated >= probeBuffer);
    return { spillBytes, probeBuffer, allocated };
  }
  for (const route of ['upload', 'rewind']) {
    const cutoff = threshold - (route === 'upload' ? 0 : envelope);
    for (const size of [cutoff, cutoff + 1, maxFile, maxFile + 1, 15]) await upload(route, size, 9);
  }

  const held = [21, 22, 23];
  let overlap;
  const pending = Promise.allSettled(held.map(seed =>
    send('/hold/' + seed, file(maxFile, seed), { 'content-type': multipart })));
  const socket = createConnection({ host: '127.0.0.1', port });
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
    socket.write('POST /hold/24 HTTP/1.1\r\nHost: sample.invalid\r\nContent-Type: ' + multipart +
      '\r\nContent-Length: ' + limit + '\r\n\r\n');
    socket.write(file(maxFile, 24));
    requests += 4;
    admitted += 4;
    const [, , , , , owners, probeBuffers, spillBytes, files] = await verify(4);
    overlap = { owners, files, spillBytes, probeBuffers };
    socket.resetAndDestroy();
    aborted++;
    // Cleanup of only the canceled request must finish before releasing the others.
    await verify(3);
    for (const seed of held) {
      const released = await send('/release/' + seed, Buffer.alloc(0));
      assert.equal(released.status, 200);
      assert.equal(released.text, 'released');
    }
    for (const result of await pending) {
      assert.equal(result.status, 'fulfilled');
      assert.equal(result.value.status, 200);
      checkFile(result.value.text, 'rewind', maxFile);
      executed++;
    }
  } finally { socket.destroy(); }
  await verify();
  await upload('rewind', maxFile - 1, 25);
  const [, disposed, completed, , , remainingOwners, , , remainingFiles] = await verify();
  return { requests, admitted, disposed, completed, executed, aborted, gzipBytes: exact.length,
    envelope, maxFile, samples, overlap, remainingOwners, remainingFiles };
}
