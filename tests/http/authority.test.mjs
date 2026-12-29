import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpCodec, HttpError } from '../../src/EdgeBridge.Cloudflare/http.mjs';

const codec = createHttpCodec();
// workerd's HTTP listener can supply a Request whose URL the JS constructor rejects.
function incoming(authority, headers = { host: authority }, scheme = 'http') {
  return {method:'GET', url:scheme + '://' + authority + '/a%2fb?x=1', headers:new Headers(headers),
    signal:new AbortController().signal, body:null};
}

test('preserve a matching numeric DNS authority when URL interprets it as invalid IPv4', async () => {
  for (const host of ['9000.0.0.1', '9000.0.0.1:5001', '300.123.9.4:65535']) {
    assert.throws(() => new URL(incoming(host).url), TypeError);
    const result = await codec.read(incoming(host, {host}, 'https'));
    assert.equal(result.scheme, 'https');
    assert.deepEqual(result.headers.host, [host]);
    assert.equal(result.rawTarget, '/a%2fb?x=1');
  }
  const ordinary = await codec.read(incoming('EXAMPLE.com:80', {}));
  assert.deepEqual(ordinary.headers.host, ['example.com']);
  assert.deepEqual((await codec.read(incoming('[::1]:8080', {}))).headers.host, ['[::1]:8080']);
});

test('a rejected URL requires an identical surviving Host and a bounded DNS name and port', async () => {
  const host = '9000.0.0.1:5001';
  const bad = e => e instanceof HttpError && e.status === 400;
  for (const headers of [{}, {host:''}, {host:'other.test'}, {host, connection:'Host'},
    {host:host + ', ' + host}, {'x-forwarded-host':host}])
    await assert.rejects(codec.read(incoming(host, headers)), bad);
  for (const value of ['9000.0.0.1:65536','9000.0.0.1:xyz','9000.0.0.1:','-lab.123','lab-.123',
    'xn--a.1','9000.00.0.1','1'.repeat(64)+'.1', '9000.0.0.1:123456',
    'a..123', 'a'.repeat(64)+'.123', 'user@lab.123','a%20b.123', 'bad host.123', '[::g]', 'lab.123:123456'])
    await assert.rejects(codec.read(incoming(value)), bad);
  await assert.rejects(createHttpCodec({maxHeaderBytes:4}).read(incoming(host)),
    e => e instanceof HttpError && e.status === 431);
});
