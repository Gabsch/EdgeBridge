import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

function file(n) {
  const payload = Buffer.alloc(n);
  for (let i = 0; i < n; i++) payload[i] = i % 251;
  return Buffer.concat([
    Buffer.from('--EdgeBoundary\r\nContent-Disposition: form-data; name="document"; filename="synthetic.bin"\r\nContent-Type: application/octet-stream\r\n\r\n'),
    payload, Buffer.from('\r\n--EdgeBoundary--\r\n')
  ]);
}

export async function inbound(send, { worker }) {
  // A second service-binding listener can share the previous listener's isolate.
  async function counters() {
    for (let i = 0; i < 30; i++) {
      const { status, text } = await send('/last');
      assert.equal(status, 200);
      const match = /^scope (\d+)\/(\d+) completed (\d+) executed (\d+) temp (none|clean|leak)$/.exec(text);
      assert.ok(match);
      const [, created, disposed, completed, executed, state] = match;
      if (created === disposed && created === completed && state !== 'leak')
        return [Number(created), Number(executed)];
      await pause(10);
    }
    throw Error('Scope cleanup failed');
  }

  const [before, previous] = await counters();
  let requests = 0, admitted = 0, succeeded = 0;
  async function check(path, body, expected, headers = {}, result) {
    const { status, text } = await send(path, body, headers);
    const rejected = worker && body.length > 65536;
    assert.equal(status, rejected ? 413 : expected, path);
    if (status === 200) {
      assert.equal(text.trim(), result, path);
      succeeded++;
    } else if (status === 422) assert.match(text, /^(BadHttpRequestException|IOException)/);
    if (!rejected) admitted++;
    requests++;
    assert.deepEqual(await counters(), [before + admitted, previous + succeeded], path);
  }

  const gzip = { 'content-encoding': 'gzip', 'content-type': 'application/octet-stream' };
  for (const n of [32768, 32769, 65536, 65537, 102400]) {
    const input = gzipSync(Buffer.alloc(n, 97));
    const read = 'read ' + n + ' 97 97 ' + input.length;
    await check('/wire', input, 200, gzip, 'read ' + input.length + ' 31 139 ' + input.length + ' gzip');
    await check('/default', input, worker && n > 65536 ? 422 : 200, gzip, read);
    await check('/limited', input, n > 32768 ? 422 : 200, gzip, read);
    const json = Buffer.from(JSON.stringify({ message: 'a'.repeat(n - 14) }));
    assert.equal(json.length, n);
    await check('/json', gzipSync(json), n > 32768 ? 413 : 200,
      { ...gzip, 'content-type': 'application/json' }, 'json ' + (n - 14));
    if (n === 102400) await check('/uncaught', input, 413, gzip);
  }
  for (const n of [32768, 32769, 65536, 65537])
    await check('/limited', Buffer.alloc(n, 97), n > 32768 ? 422 : 200, {}, 'read ' + n + ' 97 97 ' + n);

  const multipart = { 'content-type': 'multipart/form-data; boundary=EdgeBoundary' };
  const maxFile = 65536 - file(0).length;
  for (const n of [4096, 4097, 61440, maxFile, maxFile + 1, 15]) {
    await check('/upload', file(n), 200, multipart, 'document synthetic.bin ' + n + ' 1');
    if (n !== 15) await check('/rewind', file(n), n > maxFile ? 422 : 200, multipart, n + ' spill');
  }
  assert.equal(requests, 36);
  return { requests, admitted, succeeded, maxFile };
}
