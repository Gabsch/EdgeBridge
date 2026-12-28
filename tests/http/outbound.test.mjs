import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createClient } from '../../src/EdgeBridge.Cloudflare/outbound.mjs';
import { createDispatcher } from '../../src/EdgeBridge.Runtime.Mono/dispatch.mjs';

const wire = (extra = {}) => JSON.stringify({
  method: 'GET', url: 'https://inventory.invalid/items/7', headers: {}, body: null, ...extra
});
const client = fetch => createClient({ HTTP_ORIGIN: { fetch } });
// The test driver awaits the callback. Production never creates a promise
// on the stack that submitted this operation.
function post(c, id, op, data = '') {
  return new Promise((resolve, reject) => {
    c.post(id, op, data, result => result === null ? reject(Error('closed')) : resolve(result));
  });
}
function call(c, id, op, data = '') {
  const result = post(c, id, op, data);
  c.advance();
  return result;
}

test('posting never touches a host object and cancel before the owner turn issues no I/O', async () => {
  let calls = 0;
  const c = client(() => calls++);
  const req = post(c, 'id', 'open', wire());
  c.cancel('id');
  await setImmediate();
  assert.equal(calls, 0);
  c.advance();
  await assert.rejects(req, /closed/);
  assert.equal(calls, 0);
  await assert.rejects(post(c, 'id', 'read', ''));
});

test('same exchange keys on two owners never cross and a late reply is discarded', async () => {
  const first = Promise.withResolvers();
  let discarded = 0, aborted = 0;
  const a = client(req => {
    req.signal.addEventListener('abort', () => aborted++);
    return first.promise;
  });
  const b = client(() => new Response('b'));
  const pending = call(a, 'same', 'open', wire());
  await call(b, 'same', 'open', wire());
  a.cancel('same');
  assert.equal(aborted, 0);
  a.advance();
  await assert.rejects(pending);
  assert.equal(aborted, 1);
  first.resolve(new Response(new ReadableStream({ cancel() { discarded++; } })));
  await setImmediate();
  assert.equal(discarded, 1);
  assert.equal(await call(b, 'same', 'read'), btoa('b'));
  assert.equal(await call(b, 'same', 'read'), '');
  a.close();
  b.close();
});

test('eight independent exchanges, no duplicate opens, bounded streaming and cleanup', async () => {
  const bytes = Uint8Array.from({length:262144}, (_, i) => i % 251);
  const c = client(() => new Response(bytes));
  for (let k = 0; k < 8; k++) await call(c, k, 'open', wire());
  await assert.rejects(post(c, 0, 'open', wire()));
  await assert.rejects(post(c, 8, 'open', wire()));
  const first = post(c, 0, 'read', '');
  await assert.rejects(post(c, 0, 'read', ''));
  c.advance();
  const result = [await first];
  for (let i = 1; i < 8; i++) result.push(await call(c, 0, 'read'));
  assert.deepEqual(Buffer.concat(result.map(s => Buffer.from(s, 'base64'))), Buffer.from(bytes));
  assert.equal(await call(c, 0, 'read'), '');
  await call(c, 8, 'open', wire());
  c.close();
  for (let k = 1; k <= 8; k++) await assert.rejects(post(c, k, 'read', ''));
});

test('binding only, no ambient fetch, manual redirects and exact payloads', async () => {
  await assert.rejects(call(createClient({}), 'missing', 'open', wire()));
  const seen = [];
  const c = client(async request => {
    seen.push([request.method, request.redirect, (await request.bytes()).length]);
    return new Response(null, {status:307, headers:{
      Location:'https://other.invalid/', Connection:'X-Private', 'X-Private':'strip'
    }});
  });
  const body = Buffer.alloc(65536).toString('base64');
  const response = JSON.parse(await call(c, 'ok', 'open', wire({method:'POST', body})));
  assert.deepEqual(response, {status:307, headers:{location:['https://other.invalid/']}});
  for (const bad of [{url:'http://external.invalid/'}, {url:'https://user@sample.invalid/'},
    {method:'CONNECT'}, {headers:{Host:['override']}}, {headers:{'X-Large':['a'.repeat(16384)]}},
    {method:'POST', body:Buffer.alloc(65537).toString('base64')}, {method:'POST', body:'AB=='}])
    await assert.rejects(call(c, 'bad', 'open', wire(bad)));
  assert.deepEqual(seen, [['POST','manual',65536]]);
  c.close();
});

test('oversized streams, oversized headers and ambiguous encodings fail and release the reader', async () => {
  for (const headers of [{'content-length':'262145'}, {'content-encoding':'gzip'}, {'x-long':'x'.repeat(16384)}]) {
    let cancels = 0;
    const c = client(() => new Response(new ReadableStream({cancel() { cancels++; }}), {headers}));
    await assert.rejects(call(c, 1, 'open', wire()));
    assert.equal(cancels, 1);
  }
  const c = client(() => new Response(new Uint8Array(262145)));
  await call(c, 1, 'open', wire());
  await assert.rejects(call(c, 1, 'read'));
  await assert.rejects(post(c, 1, 'read', ''));
});

test('dispatcher cancels queued opens on both policies, then rejects imports after release', async () => {
  for (const guardedDispatch of [false, true]) {
    const controller = new AbortController();
    const queued = Promise.withResolvers(), reply = Promise.withResolvers();
    let imports, owner, calls = 0;
    const dispatch = createDispatcher(async methods => ({
      begin(id) {
        owner = id;
        imports = methods;
        assert.equal(imports.http(id, 'test', 'open', wire()), undefined);
        queued.resolve();
        return { response: reply.promise, pump() {} };
      },
      httpReply(id, key, result) {
        assert.equal(id, owner);
        assert.equal(key, 'test');
        assert.equal(result, null);
        reply.resolve({status:200});
      },
      cancel() {}, activeCount: () => 0
    }), { guardedDispatch, wait: () => setImmediate() });
    const result = dispatch({ signal:controller.signal, createClient:() => client(() => calls++) });
    await queued.promise;
    controller.abort();
    assert.equal((await result).status, 499);
    assert.throws(() => imports.http(owner, 'later', 'open', wire()), /Inactive/);
    assert.equal(calls, 0);
  }
});

test('length mismatch is rejected, HEAD carries only metadata and EOF does not signal cancellation', async () => {
  for (const [length, bytes] of [[9, 'abc'], [1, 'abc'], [1, null]]) {
    const c = client(() => new Response(bytes, { headers:{'content-length':String(length)} }));
    await assert.rejects(async () => {
      await call(c, 1, 'open', wire());
      while (await call(c, 1, 'read')) {}
    });
  }
  for (const [method, status, bytes, declared] of [['HEAD', 200, 'abc', '999999'],
    ['GET', 304, null, '999999'], ['GET', 200, 'abc', '3']]) {
    let aborted = false;
    const c = client(req => {
      req.signal.addEventListener('abort', () => { aborted = true; });
      return new Response(bytes, { status, headers:{'content-length':declared} });
    });
    const reply = JSON.parse(await call(c, 1, 'open', wire({method})));
    assert.deepEqual(reply.headers['content-length'], [declared]);
    if (method === 'GET' && status === 200) assert.equal(await call(c, 1, 'read'), btoa('abc'));
    assert.equal(await call(c, 1, 'read'), '');
    c.close();
    assert.equal(aborted, false);
  }
});

test('a disposed slot can be reused before the next owner turn without exceeding eight upstream calls', async () => {
  let live = 0, peak = 0, slots = 0;
  const c = createClient({ HTTP_ORIGIN: { fetch(req) {
    peak = Math.max(peak, ++live);
    req.signal.addEventListener('abort', () => live--);
    return new Response('open');
  } } }, delta => { slots += delta; });
  for (let i = 0; i < 8; i++) await call(c, i, 'open', wire());
  c.cancel(2);
  const replacement = post(c, 8, 'open', wire());
  await assert.rejects(post(c, 9, 'open', wire()));
  c.advance();
  await replacement;
  assert.equal(peak, 8);
  c.close();
  assert.equal(live, 0);
  assert.equal(slots, 0);
});
