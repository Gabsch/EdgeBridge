import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpCodec, HttpError } from '../../src/EdgeBridge.Cloudflare/http.mjs';

const url = 'https://orders.invalid/api/orders';
const post = (body, headers) => new Request(url, {method:'POST', body, headers, duplex:'half'});
const reply = (body = '', headers = {}, status = 200) => ({version:1, status, headers, body});
const error = status => e => e instanceof HttpError && e.status === status;
const codec = createHttpCodec();

test('absent and zero-byte POST streams have identical empty payloads', async () => {
  for (const request of [post(null), post(new Uint8Array(), {'Content-Length':'0'}), post('')]) {
    const data = await codec.read(request);
    assert.equal(data.method, 'POST');
    assert.equal(data.body, '');
    assert.equal(data.canHaveBody, false);
  }
  const chunked = await codec.read(post('', {'Transfer-Encoding':'chunked'}));
  assert.equal(chunked.body, '');
  assert.equal(chunked.canHaveBody, true);
  assert.ok(!('transfer-encoding' in chunked.headers));
});

test('UTF-8 raw target, decoded path segments, repeated query and Fetch header values survive', async () => {
  const request = new Request(url + '/%E6%9D%B1%E4%BA%AC%2Fpart%7C2?tag=a&tag=%7Cb#ignored', {
    headers:[['X-Value','"a,b"'], ['X-Value','c'], ['Connection','keep-alive, X-Remove'], ['X-Remove','ignore']]
  });
  const local = createHttpCodec({pathBase:'/api'});
  const data = await local.read(request);
  assert.equal(data.version, 1);
  assert.equal(data.scheme, 'https');
  assert.equal(data.rawTarget, '/api/orders/%E6%9D%B1%E4%BA%AC%2Fpart%7C2?tag=a&tag=%7Cb');
  assert.equal(data.pathBase, '/api');
  assert.equal(data.path, '/orders/東京%2Fpart|2');
  assert.equal(data.queryString, '?tag=a&tag=%7Cb');
  assert.deepEqual({...data.headers}, {host:['orders.invalid'], 'x-value':['"a,b", c']});
  assert.equal((await local.read(new Request(url+'?'))).queryString, '?');
  await assert.rejects(local.read(new Request('https://orders.invalid/apix')), error(404));
  await assert.rejects(local.read(new Request(url+'/%ff')), error(400));
});

test('bounded binary request and response preserve exact octets, including nulls and pipes', async () => {
  const payload = Uint8Array.from({length:65536}, (_,i) => i % 256);
  const data = await codec.read(post(payload));
  assert.equal(data.canHaveBody, true);
  assert.equal(data.body, Buffer.from(payload).toString('base64'));
  const response = codec.write(reply(data.body, {'Content-Type':['application/octet-stream']}), 'POST');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), payload);
  assert.throws(() => createHttpCodec({maxResponseBytes:1}).write(reply('AP8='), 'GET'), error(500));
  assert.throws(() => codec.write({...reply(),version:2}, 'GET'), error(500));
  assert.throws(() => codec.write(reply('', {'Connection':['Upgrade']}), 'GET'), error(500));
  assert.throws(() => codec.write(reply('!!!!'), 'GET'), error(500));
  assert.throws(() => codec.write(reply('', {'x-test':['bad\ncontinuation']}), 'GET'), error(500));
});

test('cookies stay separate even with comma-bearing Expires attributes, HEAD and empty statuses omit data', () => {
  const cookies = ['a=1; Expires=Wed, 21 Oct 2037 07:28:00 GMT', 'b=2; Path=/'];
  const response = codec.write(reply('', {'Set-Cookie':cookies}), 'GET');
  assert.deepEqual(response.headers.getSetCookie(), cookies);
  const head = codec.write(reply('', {'Content-Length':['12']}), 'HEAD');
  assert.equal(head.headers.get('content-length'), '12');
  assert.equal(head.body, null);
  for (const status of [204,205,304]) {
    assert.equal(codec.write(reply('AQ==', {}, status), 'GET').body, null);
  }
});

test('205 suppresses bytes and resets an advertised length without changing 304 metadata', () => {
  const fields = {'Content-Length':['1']};
  const reset = codec.write(reply('AQ==', fields, 205), 'POST');
  assert.equal(reset.body,null);
  assert.equal(reset.headers.get('content-length'),'0');
  assert.equal(codec.write(reply('', fields, 204), 'GET').headers.get('content-length'),null);
  assert.equal(codec.write(reply('', fields, 304), 'GET').headers.get('content-length'),'1');
});

test('declared oversize rejected before pull, crossing the boundary cancels without reading the tail', async () => {
  const small = createHttpCodec({maxRequestBytes:3});
  let pulls = 0, canceled = 0;
  const stream = () => new ReadableStream({
    pull(controller) { pulls++; controller.enqueue(Uint8Array.of(0,255)); },
    cancel() { canceled++; }
  }, {highWaterMark:0});
  await assert.rejects(small.read(post(stream(), {'Content-Length':'4'})), error(413));
  assert.equal(pulls, 0);
  await assert.rejects(small.read(post(stream())), error(413));
  assert.equal(pulls, 2);
  assert.equal(canceled, 1);
  for (const n of ['-1','1, 1','0','2']) {
    await assert.rejects(small.read(post(Uint8Array.of(42),{'Content-Length':n})), error(400));
  }
  assert.equal((await small.read(post('abc'))).body, 'YWJj');
});

test('abort interrupts a blocked read, releases ownership and propagates the cancellation reason', async () => {
  const abort = new AbortController();
  const started = Promise.withResolvers();
  let canceled = false;
  const stream = new ReadableStream({
    pull() { started.resolve(); },
    cancel() { canceled = true; }
  }, {highWaterMark:0});
  const pending = codec.read(post(stream),abort.signal);
  await started.promise;
  abort.abort(new Error('disconnect'));
  await assert.rejects(pending, e => e === abort.signal.reason);
  assert.equal(canceled, true);
  assert.equal(stream.locked,false);
});

test('metadata limits and unavailable features fail explicitly', async () => {
  assert.throws(() => createHttpCodec({maxRequestBytes:-1}), RangeError);
  assert.throws(() => createHttpCodec({pathBase:'api/'}), TypeError);
  await assert.rejects(createHttpCodec({maxTargetBytes:10}).read(new Request(url)), error(414));
  const small = createHttpCodec({maxHeaderBytes:24});
  await assert.rejects(small.read(post(null,{'X-Key':'too-long'})), error(431));
  assert.throws(() => small.write(reply('',{'x-key':['x'.repeat(16)]}), 'GET'), error(500));
  for (const unsupported of [{Upgrade:'websocket'},{Trailer:'Digest'},{'Transfer-Encoding':'gzip'}]) {
    await assert.rejects(codec.read(post(null,unsupported)), error(501));
  }
});

test('the host owns close and keep-alive, including response fields named by Connection', () => {
  // Closing a transport is a host decision. Strip these directives instead of failing the reply.
  const response = codec.write(reply('AQ==', {
    'X-First':['secret'], Connection:['close, X-FIRST', 'keep-alive, x-last'],
    'Keep-Alive':['timeout=5'], cOnNeCtIoN:['x-Other'], 'X-Other':['hidden'],
    'X-Last':['also hidden'], 'X-End-To-End':['visible']
  }), 'GET');
  assert.deepEqual([...response.headers], [['x-end-to-end','visible']]);
  for (const fields of [
    {Connection:['upgrade']}, {Upgrade:['websocket']}, {Trailer:['Digest']},
    {'Transfer-Encoding':['chunked']}, {Connection:['not a field']},
    {Connection:['x-bad'], 'X-Bad':['bad\ncontinuation']},
    {Connection:['x-bad'], 'X-Bad':[3]}, {Connection:['x-bad'], 'X-Bad':'bad'}
  ]) assert.throws(() => codec.write(reply('', fields), 'GET'), error(500));
});

test('each stripped response field counts toward the byte and field limits', () => {
  const fields = {X:['é'], Connection:['x']};
  // X: é + CRLF is 7 bytes. Connection: x + CRLF adds 15.
  assert.equal(createHttpCodec({maxHeaderBytes:22}).write(reply('',fields),'GET').status,200);
  assert.throws(() => createHttpCodec({maxHeaderBytes:21}).write(reply('',fields),'GET'),error(500));
  fields.X = Array(99).fill('a');
  assert.equal(codec.write(reply('',fields),'GET').status, 200);
  fields.X.push('b');
  assert.throws(() => codec.write(reply('',fields),'GET'), error(500));
});

test('only surviving Content-Encoding describes the returned octets', async () => {
  const fields = {'Content-Encoding':['gzip'], 'Content-Length':['3']};
  const encoded = codec.write(reply('H4sI', fields), 'GET');
  assert.equal(encoded.headers.get('content-encoding'),'gzip');
  assert.deepEqual(new Uint8Array(await encoded.arrayBuffer()), Uint8Array.of(31,139,8));
  // An intermediary must never drop the representation's encoding while
  // delivering the encoded bytes. Exercise both field orders.
  for (const fields of [
    {Connection:['content-encoding'], 'CONTENT-Encoding':['gzip']},
    {'Content-Encoding':['gzip'], connection:['X-Private, cOnTeNt-EnCoDiNg']}
  ]) assert.throws(() => codec.write(reply('H4sI', fields), 'GET'), error(500));
  assert.equal(codec.write(reply('AQ==', {Connection:['content-encoding']}), 'GET').status, 200);
});

test('HEAD and 304 allow representation lengths independent of body bytes but reject malformed metadata', () => {
  for (const [method,status] of [['HEAD',200], ['GET',304]]) {
    for (const length of ['0','1234567','9223372036854775807']) {
      const result = codec.write(reply('', {'Content-Length':[length]}, status), method);
      assert.equal(result.headers.get('content-length'),length);
      assert.equal(result.body,null);
    }
    for (const values of [[''], ['-1'], ['1.5'], ['+1'], ['bogus'], ['3','3'], ['3, 3'],
        ['9223372036854775808']])
      assert.throws(() => codec.write(reply('', {'Content-Length':values}, status), method), error(500));
  }
  for (const status of [204, 205])
    assert.throws(() => codec.write(reply('', {'Content-Length':['bogus']}, status), 'GET'), error(500));
  for (const values of [['3'], ['1','1'], ['bogus'], ['01']])
    assert.throws(() => codec.write(reply('AQ==', {'Content-Length':values}), 'GET'), error(500));
  assert.throws(() => codec.write(reply('AQ==', {'Content-Length':['2'],
    Connection:['Content-Length']}), 'GET'), error(500));
});
