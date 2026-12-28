import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';

const held = new Set(['partial', 'discard', 'token', 'timeout', 'drop', 'dropbody', 'deadline']);

function fail(code) {
  // Only test-defined stages and numeric status codes reach the launcher.
  throw Object.assign(Error('HTTP verification failed'), { code });
}

async function bounded(promise, stage) {
  const controller = new AbortController();
  try {
    const timeout = pause(5000, null, { signal: controller.signal }).then(() => fail(stage));
    await Promise.race([promise, timeout]);
  } finally { controller.abort(); }
}

// A fixed synthetic listener. Never forward a request to an actual network origin.
export async function httpOrigin() {
  const gates = new Map(), pairs = new Map(), seen = new Set();
  let canceled = 0, expired = 0;
  const server = createServer(async (req, res) => {
    const [, base, kind, key, name] = req.url.split('/');
    const id = [kind, key, name].join('/');
    assert.equal(base, 'probe');
    assert.ok(!seen.has(id));
    seen.add(id);
    assert.equal(req.method, kind === 'post' ? 'POST' : 'GET');
    assert.equal(req.headers['x-key'], key);
    assert.equal(req.headers['x-client'], name);
    assert.equal(req.headers['x-stamp'], 'yes');
    if (kind === 'capacity') {
      // The ninth attempt (Slot8) must never reach the binding. End each
      // response immediately so only the managed consumer holds it open.
      assert.match(key, /^Slot[0-79]$/);
      assert.equal(name, Number(key.at(-1)) % 2 === 0 ? 'probe' : 'second');
      res.writeHead(200, { 'content-length': '1' });
      res.end('x');
      return;
    }
    if (kind === 'post') {
      assert.equal(req.headers['content-type'], 'application/octet-stream');
      const body = [];
      for await (const chunk of req) body.push(chunk);
      assert.deepEqual(Buffer.concat(body), Buffer.from([0, 1, 127, 128, 255]));
    }

    const bytes = Buffer.alloc(4117);
    // Every segment carries its own operation's identity, including after a partial read.
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i + id.charCodeAt(i % id.length)) % 256;
    const gate = held.has(kind) ? gates.get(key) : undefined;
    // Force the previous stream to close while its invocation is still active.
    if (kind === 'again' && key === 'discard')
      await bounded(gates.get(key).closed.promise, 'unread response disposal');
    const timer = setTimeout(() => { expired++; res.destroy(); }, 9000);
    res.once('close', () => {
      clearTimeout(timer);
      if (!res.writableFinished) canceled++;
      gate?.closed.resolve();
    });
    if (kind === 'pair') {
      // Neither response starts until both requests from one owner have arrived.
      if (!pairs.has(key)) {
        const pair = Promise.withResolvers();
        pairs.set(key, pair);
        await bounded(pair.promise, 'parallel requests did not overlap');
      } else {
        pairs.get(key).resolve();
        pairs.delete(key);
      }
    }

    if (!['drop', 'deadline', 'timeout'].includes(kind)) {
      res.writeHead(kind === 'status' ? 409 : kind === 'retry' ? 503 : 200, {
        'content-type': 'application/octet-stream', 'x-reply': id
      });
      res.write(bytes.subarray(0, 37));
    }
    const finish = () => res.end(bytes.subarray(37));
    if (held.has(kind)) {
      gate.release = finish;
      gate.started.resolve();
    } else {
      await pause(kind === 'slow' ? 80 : 3);
      finish();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: server.address().port,
    gate(key) {
      const gate = { started: Promise.withResolvers(), closed: Promise.withResolvers() };
      gates.set(key, gate);
      return gate;
    },
    counts() { return { calls: seen.size, canceled, pairs: pairs.size, expired }; },
    close() { server.close(); server.closeAllConnections(); }
  };
}

export async function verifyHttp(send, { port, worker, origin }) {
  let requests = 0, calls = 0;
  const path = (kind, key) => {
    requests++;
    calls += ['pair', 'retry', 'discard'].includes(kind) ? 2 : 1;
    return '/verify/' + kind + '/' + key;
  };
  async function check(kind, key) {
    const result = await send(path(kind, key));
    const expected = kind === 'deadline' ? 504 : ['token', 'timeout'].includes(kind) ? 422 : 200;
    if (result.status !== expected) fail(kind + ' HTTP ' + result.status);
    if (kind === 'token' || kind === 'timeout') {
      assert.equal(result.text, 'canceled');
    } else if (kind === 'deadline') {
      assert.equal(result.text, '');
    } else {
      const id = (['retry', 'discard'].includes(kind) ? 'again' : kind) + '/' + key;
      assert.equal(result.text, id + '/probe' + (kind === 'pair' ? '|' + id + '/second' : ''));
    }
  }
  async function poll(route, value) {
    for (let i = 0; i < 80; i++) {
      const result = await send(route);
      assert.equal(result.status, 200);
      if (result.text === value) return;
      await pause(10);
    }
    fail('missing state ' + route);
  }

  await check('fast', 'Warm');
  if (worker) {
    // A different authority must be rejected before reaching the configured origin.
    const before = origin.counts();
    requests++;
    const refusal = await send('/verify/foreign/Foreign');
    assert.equal(refusal.status, 200);
    assert.equal(refusal.text, 'refused');
    assert.deepEqual(origin.counts(), before);

    requests++;
    const capacity = await send('/verify/capacity/Capacity');
    assert.equal(capacity.status, 200);
    assert.equal(capacity.text, 'replaced');
    calls += 9;
    assert.deepEqual(origin.counts(), { ...before, calls: before.calls + 9 });
  }
  for (let i = 0; i < 4; i++) {
    await Promise.all(['slow', 'fast', 'post', 'pair', 'status', 'retry', 'slow', 'fast']
      .map((kind, j) => check(kind, 'Wave' + i + 'x' + j)));
  }

  const partial = origin.gate('Partial');
  await Promise.all([
    check('partial', 'Partial'),
    (async () => {
      await poll('/stage/Partial', 'reading');
      await check('fast', 'WhileReading');
      partial.release();
    })()
  ]);
  await bounded(partial.closed.promise, 'partial close');

  const elapsed = {};
  for (const kind of ['discard', 'token', 'timeout', ...(worker ? ['deadline'] : [])]) {
    const gate = origin.gate(kind);
    const start = performance.now();
    await check(kind, kind);
    elapsed[kind] = Math.round(performance.now() - start);
    if (kind === 'timeout') assert.ok(elapsed[kind] >= 240);
    if (kind === 'token') assert.ok(elapsed[kind] >= 160);
    if (kind === 'deadline') assert.ok(elapsed[kind] >= 3600);
    await bounded(gate.closed.promise, kind + ' close');
  }

  for (const kind of ['drop', 'dropbody']) {
    const gate = origin.gate(kind);
    const socket = createConnection({ host: '127.0.0.1', port });
    try {
      await once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
      socket.write('GET ' + path(kind, kind) + ' HTTP/1.1\r\nHost: sample.invalid\r\n\r\n');
      await bounded(gate.started.promise, kind + ' start');
      if (kind === 'dropbody') await poll('/stage/dropbody', 'reading');
      await check('fast', 'During' + kind);
      socket.resetAndDestroy();
      await bounded(gate.closed.promise, kind + ' close');
      await check('fast', 'After' + kind);
    } finally { socket.destroy(); }
  }

  await check('pair', 'Recovery');
  await poll('/counts', requests + '/' + requests + '/0');
  const counts = origin.counts();
  assert.deepEqual(counts, { calls, canceled: worker ? 6 : 5, pairs: 0, expired: 0 });
  let dispatch;
  if (worker) {
    dispatch = JSON.parse((await send('/dispatch')).text);
    assert.ok(dispatch.start >= requests);
    assert.deepEqual(dispatch, { start: dispatch.start, finish: dispatch.start,
      cancel: 2, timeout: 1, retire: 0, pending: [0, 0, 0, 0, 0] });
  }
  return { requests, disposed: requests, ...counts, elapsed, dispatch };
}
