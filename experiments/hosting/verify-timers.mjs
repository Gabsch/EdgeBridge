import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';

const deadline = 4000;

export function verifyWrapper(guardedDispatch, http = false) {
  return `import { createWorker } from './index.js';
    const stats = {start:0,finish:0,cancel:0,timeout:0,retire:0};
    const app = createWorker({timeoutMs:${deadline}, guardedDispatch:${guardedDispatch}, onEvent(e) {
      if (Object.hasOwn(stats, e.type)) stats[e.type]++;
      if (e.type === 'finish') stats.pending = [e.active,e.queued,e.running,e.managed${http ? ',e.exchanges' : ''}];
    }});
    export default {
      fetch(req, env, ctx) {
        if (new URL(req.url).pathname === '/dispatch') return Response.json(stats);
        return app.fetch(req, env, ctx);
      }
    };`;
}

export async function verifyTimers(send, { port, worker }) {
  const expected = new Map(), elapsed = {};
  async function get(path) {
    const { status, text } = await send(path);
    if (status !== 200) {
      // Only the probe's own synthetic path and numeric HTTP status are safe to report.
      const error = Error('Timer request failed');
      error.code = path + ' HTTP ' + status;
      throw error;
    }
    return text;
  }

  async function timed(key, kind, ms) {
    const start = performance.now();
    const text = await get('/timed/' + key + '/' + kind + '/' + ms);
    elapsed[key] = Math.round(performance.now() - start);
    // Allow clock granularity, but reject a callback delivered immediately.
    assert.ok(elapsed[key] >= 0.8 * ms * (kind === 'periodic' ? 2 : 1), key);
    const id = Number(text.split('/')[2]);
    assert.ok(Number.isSafeInteger(id) && id > 0);
    assert.equal(text, key + '/' + kind + '/' + id);
    expected.set(key, id);
  }

  // Poll the application through a fresh request, including on Kestrel where
  // the HTTP body can arrive before async request scope disposal finishes.
  async function states(until) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const [peak, ...entries] = (await get('/states')).trim().split('\n');
      const map = new Map(entries.map(line => {
        const [key, id, state, disposed] = line.split(' ');
        return [key, { id: Number(id), state, disposed: Number(disposed) }];
      }));
      if (until(map)) return { peak: Number(peak), map };
      await pause(10);
    }
    throw Error('Timer request lifecycle did not reach the expected state');
  }

  assert.equal(await get('/last'), 'healthy');
  await timed('Warm', 'delay', 100);
  assert.equal(await get('/prime/35'), 'primed');
  await timed('AfterShort', 'delay', 100);
  await timed('Cancel', 'cancel', 100);
  await timed('SameRequest', 'disposed', 100);
  assert.equal(await get('/prime/900'), 'primed');
  await timed('AfterLong', 'delay', 100);
  assert.equal(await get('/prime/35'), 'primed');
  await pause(140);
  await timed('Expired', 'cancel', 100);
  await timed('Periodic', 'periodic', 60);
  await timed('WaitAsync', 'wait', 100);

  await Promise.all(Array.from({ length: 8 }, (_, i) =>
    timed('Wave' + i, i % 2 ? 'cancel' : 'delay', 150 + 7 * i)));
  assert.ok((await states(() => true)).peak >= 2, 'No timers overlapped');

  const socket = createConnection({ host: '127.0.0.1', port });
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
    socket.write('GET /timed/Reset/delay/30000 HTTP/1.1\r\nHost: sample.invalid\r\n\r\n');
    const armed = await states(map => map.get('Reset')?.state === 'pending');
    expected.set('Reset', armed.map.get('Reset').id);
    await Promise.all([
      timed('Sibling', 'delay', 350),
      states(map => ['Reset', 'Sibling'].every(k => map.get(k)?.state === 'pending'))
        .then(() => socket.resetAndDestroy())
    ]);
  } finally { socket.destroy(); }
  await states(map => map.get('Reset')?.state === 'aborted');

  if (worker) {
    const start = performance.now();
    const result = await send('/timed/Deadline/delay/30000');
    elapsed.Deadline = Math.round(performance.now() - start);
    assert.ok(elapsed.Deadline >= deadline * 0.9);
    assert.equal(result.status, 504);
    assert.equal(result.text, '');
    const observed = await states(map => map.get('Deadline')?.state === 'aborted');
    expected.set('Deadline', observed.map.get('Deadline').id);
  }

  await timed('Recovery', 'delay', 100);
  const { peak, map } = await states(m => [...m.values()].every(s => s.disposed === 1));
  assert.equal(map.size, expected.size);
  assert.equal(new Set(expected.values()).size, expected.size);
  for (const [key, id] of expected) {
    const state = key === 'Reset' || key === 'Deadline' ? 'aborted' : 'done';
    assert.deepEqual(map.get(key), { id, state, disposed: 1 });
  }
  let dispatch;
  if (worker) {
    dispatch = JSON.parse(await get('/dispatch'));
    assert.ok(dispatch.start >= map.size);
    assert.deepEqual(dispatch, { start: dispatch.start, finish: dispatch.start,
      cancel: 1, timeout: 1, retire: 0, pending: [0, 0, 0, 0] });
  }
  return { elapsed, peak, disposed: map.size, aborted: worker ? 2 : 1, dispatch };
}
