import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createDispatcher } from '../../src/EdgeBridge.Runtime.Mono/dispatch.mjs';

// Experiment only. One latch per owner. The JS caller has no notification
// for work posted solely to the managed SynchronizationContext.
function latch() {
  let pending = false, waiter;
  return {
    wake() {
      if (waiter) { const take = waiter; waiter = undefined; take(); }
      else pending = true;
    },
    wait() {
      if (pending) { pending = false; return Promise.resolve(); }
      assert.equal(waiter, undefined);
      return new Promise(resolve => { waiter = resolve; });
    },
    get waiting() { return Boolean(waiter); }
  };
}

test('an owner wakeup must remember work posted before wait and coalesce duplicates', async () => {
  const a = latch(), b = latch();
  a.wake();
  a.wake();
  await a.wait();
  assert.equal(a.waiting, false);
  // The same owner can park again after a delivered wakeup.
  for (let cycle = 0; cycle < 2; cycle++) {
    const next = a.wait();
    b.wake();
    assert.equal(a.waiting, true);
    a.wake();
    await next;
    assert.equal(a.waiting, false);
  }
});

test('a JS event alone cannot advance a runnable managed continuation', async () => {
  const pulse = latch(), response = Promise.withResolvers();
  let ticks = 0;
  const dispatch = createDispatcher(async () => ({
    begin: () => ({response:response.promise, pump() {
      if (++ticks === 2) response.resolve({status:200});
    }}),
    cancel() {}, activeCount: () => 0
  }), {guardedDispatch:true, wait: () => pulse.wait()});
  const result = dispatch({signal:new AbortController().signal});
  await setImmediate();
  // No host work exists to produce a wakeup. A bounded fallback is necessary.
  assert.equal(ticks, 1);
  assert.equal(pulse.waiting, true);
  pulse.wake();
  assert.deepEqual(await result, {status:200});
  assert.equal(ticks, 2);
});

test('a parked owner needs an explicit cancellation wakeup to drain', async () => {
  const pulse = latch(), response = Promise.withResolvers();
  const controller = new AbortController();
  let canceled = false;
  const dispatch = createDispatcher(async () => ({
    begin: () => ({response:response.promise, pump() {
      if (canceled) response.resolve({status:200});
    }}),
    cancel() { canceled = true; pulse.wake(); },
    activeCount: () => 0
  }), {guardedDispatch:true, wait: () => pulse.wait()});
  const result = dispatch({signal:controller.signal});
  await setImmediate();
  assert.equal(pulse.waiting, true);
  controller.abort();
  assert.deepEqual(await result, {status:499});
  assert.equal(pulse.waiting, false);
});
