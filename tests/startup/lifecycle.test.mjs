import test from 'node:test';
import assert from 'node:assert/strict';
import { createStartup } from '../../src/EdgeBridge.Runtime.Mono/startup.mjs';

test('overlapping cold calls join one initialization and reuse the instance', async () => {
  const gate = Promise.withResolvers();
  let starts = 0;
  const acquire = createStartup(() => { starts++; return gate.promise; });
  const calls = Array.from({length: 32}, acquire);
  await Promise.resolve();
  assert.equal(starts, 1);
  assert.equal(new Set(calls).size, 1);
  const instance = {};
  gate.resolve(instance);
  for (const result of await Promise.all(calls)) assert.equal(result, instance);
  assert.equal(await acquire(), instance);
  assert.equal(starts, 1);
});

test('one transient preflight failure affects all waiters and recovers on the next call', async () => {
  let checks = 0, starts = 0;
  const acquire = createStartup(() => ++starts, () => {
    if (++checks === 1) throw Error('fixture unavailable');
  });
  const results = await Promise.allSettled([acquire(), acquire()]);
  assert.ok(results.every(r => r.status === 'rejected' && r.reason.cause.message === 'fixture unavailable'));
  assert.equal(starts, 0);
  assert.deepEqual(await Promise.all([acquire(), acquire()]), [1, 1]);
  assert.equal(checks, 2);
});

test('a permanently failing preflight exhausts exactly one retry', async () => {
  let checks = 0;
  const acquire = createStartup(() => assert.fail('must not initialize'), async () => {
    checks++;
    throw Error('bad fixture');
  });
  await assert.rejects(acquire(), /One retry/);
  await assert.rejects(acquire(), /fresh Worker isolate/);
  await assert.rejects(acquire(), /fresh Worker isolate/);
  assert.equal(checks, 2);
});

for (const kind of ['sync', 'async']) {
  test(kind + ' failure after entering Mono creation retires the instance', async () => {
    let calls = 0;
    const acquire = createStartup(() => {
      calls++;
      if (kind === 'sync') throw Error('interrupted');
      return Promise.reject(Error('interrupted'));
    });
    const results = await Promise.allSettled([acquire(), acquire()]);
    assert.ok(results.every(r => r.status === 'rejected' && /fresh Worker isolate/.test(r.reason.message)));
    await assert.rejects(acquire(), /fresh Worker isolate/);
    assert.equal(calls, 1);
    assert.equal(await createStartup(() => 'fresh instance')(), 'fresh instance');
  });
}

for (const stage of ['prepare', 'initialize']) {
  test(stage + ' timeout retires once even after a late rejection', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const slow = Promise.withResolvers(), entered = Promise.withResolvers();
    const reports = [];
    let signal, attempts = 0;
    function stall(value) {
      signal = value;
      attempts++;
      entered.resolve();
      return slow.promise;
    }
    const acquire = createStartup(stage === 'initialize' ? stall : () => assert.fail('Unexpected initialization'),
      stage === 'prepare' ? stall : undefined, { timeoutMs: 200, onFailure: e => reports.push(e) });
    const first = acquire();
    assert.equal(acquire(), first);
    await entered.promise;
    t.mock.timers.tick(200);
    await assert.rejects(first, /fresh Worker isolate/);
    assert.ok(signal.aborted);
    slow.reject(Error('Late completion'));
    await assert.rejects(acquire(), /fresh Worker isolate/);
    assert.equal(attempts, 1);
    assert.deepEqual(reports, [{ attempt: 1, retryable: false, timedOut: true }]);
  });
}
