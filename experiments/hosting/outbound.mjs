import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';

async function bounded(promise, ms = 5000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Origin barrier timed out')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

export async function startOrigin() {
  const gates = new Map();
  const server = createServer((req, res) => {
    const gate = gates.get(req.url);
    const started = Date.now();
    const timer = setTimeout(() => res.end(gate ? 'late' : req.url + '/' + req.headers['x-stamp']),
      gate ? 3200 : req.url.includes('Slow') ? 120 : 5);
    res.once('close', () => {
      clearTimeout(timer);
      gate?.closed.resolve({ natural: res.writableFinished, ms: Date.now() - started });
    });
    if (!gate || req.url.endsWith('DropBody')) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('origin=', () => gate?.started.resolve());
    } else gate.started.resolve();
  });
  server.listen(0, '127.0.0.1');
  await bounded(once(server, 'listening'));
  return {
    port: server.address().port,
    gate(name) {
      const pair = { started: Promise.withResolvers(), closed: Promise.withResolvers() };
      gates.set('/probe/' + name, pair);
      return pair;
    },
    close() { server.close(); server.closeAllConnections(); }
  };
}

export async function outbound(send, { port, worker, origin }) {
  const mode = process.env.SIMPLE_CLIENT === '1' ? 'simple' : 'stream';
  const waves = Number(process.env.WAVES ?? '12');
  assert.ok(Number.isInteger(waves) && waves >= 0 && waves <= 24);
  const path = name => '/out/' + name + '/' + mode;
  const counts = { correct: 0, ownership: 0, canceled: 0, deadline: 0, unavailable: 0 };
  const expected = name => 'origin=/probe/' + name + '/yes';

  async function success(name) {
    const { status, text } = await send(path(name));
    assert.equal(status, 200);
    assert.equal(text, expected(name));
  }

  await success('First');
  for (let i = 0; i < waves; i++) {
    await Promise.all(Array.from({ length: 8 }, async (_, j) => {
      const name = (j % 2 ? 'Slow' : 'Fast') + i + 'x' + j;
      const { status, text } = await send(path(name));
      if (worker && status === 422 && ['ownership', 'canceled'].includes(text)) counts[text]++;
      else if (worker && status === 504) counts.deadline++;
      else if (worker && status === 503) counts.unavailable++;
      else {
        assert.equal(status, 200);
        assert.equal(text, expected(name));
        counts.correct++;
      }
    }));
  }
  assert.equal(Object.values(counts).reduce((a, b) => a + b), waves * 8);
  const binding = process.env.HTTP_BINDING === '1';
  if (binding) assert.equal(counts.correct, waves * 8, 'A bound client failed under overlap');
  const stats = { mode, waves, counts };
  const health = await send('/last');
  if (worker && health.status === 503) return { ...stats, retired: true, cancellation: 'skipped' };
  assert.equal(health.text, 'healthy');

  const gate = origin.gate('Timeout');
  const timeout = await send(path('Timeout'));
  stats.timeout = await bounded(gate.closed.promise);
  if (!binding && worker && timeout.status === 200) {
    assert.equal(timeout.text, 'late');
    assert.equal(stats.timeout.natural, true);
  } else {
    assert.equal(timeout.status, 422);
    assert.equal(timeout.text, 'canceled');
    assert.equal(stats.timeout.natural, false);
  }

  for (const name of ['DropHeaders', 'DropBody']) {
    const channel = origin.gate(name);
    const socket = createConnection({ host: '127.0.0.1', port });
    try {
      await bounded(once(socket, 'connect'));
      socket.write('GET ' + path(name) + ' HTTP/1.1\r\nHost: sample.invalid\r\n\r\n');
      await bounded(channel.started.promise);
      await pause(80);
      socket.resetAndDestroy();
      await success('Neighbor' + name);
      stats[name] = await bounded(channel.closed.promise);
      assert.equal(stats[name].natural, false);
      await success('Recovery' + name);
    } finally { socket.destroy(); }
  }
  await success('Recover');
  return stats;
}
