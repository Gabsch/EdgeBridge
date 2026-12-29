import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBodyChannel, createHttpCodec, HttpError } from '../../src/EdgeBridge.Cloudflare/http.mjs';

const url = 'https://app.invalid/bytes';
const payload = new Uint8Array([0, 255, 0x80, 1, 2]);
const upload = () => new Request(url, {method:'POST', body:payload});
const status = code => e => e instanceof HttpError && e.status === code;
const wire = (version, body) => JSON.stringify({version, status:200, body, headers:{}});
const host = overrides => ({
  BodyTransportVersion: () => 2,
  Start: () => assert.fail('Unexpected v1 call'),
  StartBinary: () => assert.fail('Unexpected v2 call'),
  TakeBody: () => assert.fail('Unexpected take'),
  ...overrides
});

test('unknown settings fail before startup, and default v1 never probes an export', async () => {
  for (const unsupported of [true, '', null, 'binary', 'binary-v3'])
    assert.throws(() => createBodyChannel(unsupported), TypeError);
  assert.throws(() => createBodyChannel('binary-v2', 42), TypeError);
  const channel = createBodyChannel();
  const app = host({BodyTransportVersion: () => assert.fail('Unexpected handshake')});
  channel.bind(app);
  const request = await createHttpCodec({bodyChannel:channel}).read(upload());
  assert.equal(request.body, 'AP+AAQI=');
  assert.equal(channel.binary, false);
  assert.throws(() => channel.bind(app), /already selected/);
});

for (const [missing, value] of [
  ['BodyTransportVersion', undefined], ['BodyTransportVersion', () => 3],
  ['StartBinary', undefined], ['TakeBody', undefined]
]) test('fallback before dispatch for ' + missing + '=' + value, async () => {
  const selected = [], starts = [];
  const channel = createBodyChannel('binary-v2', value => selected.push(value));
  const codec = createHttpCodec({bodyChannel:channel});
  const first = await codec.read(upload()); // readRequest precedes shared boot
  const app = host({[missing]:value, Start:(id, input) => starts.push([id, JSON.parse(input)])});
  channel.bind(app);
  channel.begin(app, 'cold', first);
  channel.begin(app, 'warm', await codec.read(upload()));
  assert.deepEqual(selected, ['base64-v1']);
  assert.deepEqual(starts.map(([id, r]) => [id, r.version, r.body]),
    [['cold', 1, 'AP+AAQI='], ['warm', 1, 'AP+AAQI=']]);
  assert.throws(() => channel.finish(app, 'cold', wire(2, '')), status(500));
  const reply = channel.finish(app, 'warm', wire(1, 'AP+AAQI='));
  assert.deepEqual(new Uint8Array(await codec.write(reply, 'POST').arrayBuffer()), payload);
});

test('binary bodies are separate, scoped to one owner and consumed once, including empty input', async () => {
  const selected = [], pending = new Map();
  const channel = createBodyChannel('binary-v2', mode => selected.push(mode));
  const codec = createHttpCodec({bodyChannel:channel});
  const app = host({
    StartBinary(id, text, bytes) {
      const r = JSON.parse(text);
      assert.equal(r.version, 2);
      assert.equal(r.body, '');
      assert.equal(r.canHaveBody, id === 'upload');
      assert.ok(bytes instanceof Uint8Array);
      pending.set(id, bytes.slice());
    },
    TakeBody(id) {
      const bytes = pending.get(id);
      if (!pending.delete(id)) throw Error('Expired');
      return bytes;
    }
  });
  const first = await codec.read(upload());
  channel.bind(app);
  channel.begin(app, 'upload', first);
  channel.begin(app, 'empty', await codec.read(new Request(url, {method:'POST'})));
  for (const id of ['empty', 'upload']) {
    const reply = channel.finish(app, id, wire(2, ''));
    const bytes = new Uint8Array(await codec.write(reply, 'POST').arrayBuffer());
    assert.deepEqual(bytes, id === 'upload' ? payload : new Uint8Array());
    assert.throws(() => channel.finish(app, id, wire(2, '')), /Expired/);
  }
  assert.deepEqual(selected, ['binary-v2']);
  assert.equal(pending.size, 0);
});

test('binary v2 enforces wire version, body type, lengths, suppression and configured limits', async () => {
  const channel = createBodyChannel('binary-v2');
  channel.bind(host());
  const codec = createHttpCodec({bodyChannel:channel, maxRequestBytes:4, maxResponseBytes:5});
  await assert.rejects(codec.read(upload()), status(413));
  for (const invalid of [wire(1, ''), wire(2, 'AA=='), wire(2, null)])
    assert.throws(() => channel.finish(host(), 'a', invalid), status(500));
  const reply = {version:2, status:200, body:payload, headers:{}};
  for (const body of [null, '', [], payload.buffer, new Uint8Array(6)])
    assert.throws(() => codec.write({...reply, body}, 'GET'), status(500));
  assert.throws(() => codec.write({...reply, version:1}, 'GET'), status(500));
  assert.throws(() => codec.write({...reply, headers:{'content-length':['6']}}, 'GET'), status(500));
  assert.deepEqual(new Uint8Array(await codec.write(reply, 'GET').arrayBuffer()), payload);
  assert.equal(codec.write(reply, 'HEAD').body, null);
  for (const code of [204, 205, 304])
    assert.equal(codec.write({...reply, status:code}, 'GET').body, null);
});

test('throwing probe, start or take never replays an invocation through v1', async () => {
  const fail = () => { throw Error('broken interop'); };
  const broken = createBodyChannel('binary-v2');
  assert.throws(() => broken.bind(host({BodyTransportVersion:fail})), /broken interop/);
  let legacy = 0;
  const channel = createBodyChannel('binary-v2');
  const app = host({Start:() => legacy++, StartBinary:fail, TakeBody:fail});
  channel.bind(app);
  const request = await createHttpCodec({bodyChannel:channel}).read(upload());
  assert.throws(() => channel.begin(app, 'a', request), /broken interop/);
  assert.throws(() => channel.finish(app, 'a', wire(2, '')), /broken interop/);
  assert.equal(legacy, 0);
});
