import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

// Test malformed synthetic messages directly. A real HTTP listener may
// normalize the fields or reject these messages before Fetch can see them.
const { createHttpCodec, HttpError } = await import(pathToFileURL(process.argv[2]));
const is = status => e => e instanceof HttpError && e.status === status;
for (const transport of ['binary', 'lazy']) {
  const stats = {pulled:0};
  const codec = createHttpCodec({transport, stats, maxRequestBytes:8, maxResponseBytes:8});
  const signal = new AbortController().signal;
  async function message(length, actual, extra) {
    const headers = new Headers(extra);
    if (length !== null) headers.set('content-length', length);
    const body = actual === null ? null : new ReadableStream({
      start(c) { c.enqueue(new Uint8Array(actual)); c.close(); }
    });
    let pull;
    const before = stats.pulled;
    const meta = await codec.read({method:'POST', url:'https://sample.invalid/', headers, body},
      signal, read => { pull = read; });
    if (pull) {
      assert.equal(stats.pulled, before);
      assert.equal(meta.body.length, 0);
      assert.equal(meta.canHaveBody, true);
      assert.equal(transport, 'lazy');
      meta.body = await pull(signal);
    }
    return meta;
  }
  await assert.rejects(message(9, 0), is(413));
  assert.equal(stats.pulled, 0);
  await assert.rejects(message(7, 8), is(400));
  await assert.rejects(message(8, 7), is(400));
  await assert.rejects(message(8, null), is(400));
  await assert.rejects(message(0, 1), is(400));
  await assert.rejects(message(1, 1, {'transfer-encoding':'chunked'}), is(400));
  await assert.rejects(message(null, 9), is(413));
  assert.equal((await message(0, null)).canHaveBody, false);
  assert.equal((await message(null, 0, {'transfer-encoding':'chunked'})).canHaveBody, true);
  assert.equal((await message(8, 8)).body.length, 8);
  const reply = {version:1, status:200, headers:{}};
  for (const body of [null, '', 'AA==', [1], new Uint8Array(9)])
    assert.throws(() => codec.write({...reply, body}, 'GET'), is(500));
  assert.throws(() => codec.write({...reply, headers:{'content-length':['7']}, body:new Uint8Array(8)}, 'GET'), is(500));
  assert.equal((await codec.write({...reply, body:new Uint8Array(8)}, 'GET').arrayBuffer()).byteLength, 8);
}
