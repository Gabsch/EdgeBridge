import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createDispatcher } from '../../src/EdgeBridge.Runtime.Mono/dispatch.mjs';

// Count host turns instead of relying on the machine's timer precision.
function fixture(begin, allowPump) {
  const events = [];
  let waits = 0;
  const dispatch = createDispatcher(async methods => ({
    begin(id) { return begin(id, methods); },
    cancel() {},
    activeCount() { return 0; }
  }), {
    guardedDispatch: true,
    wait: () => { waits++; return setImmediate(); },
    onEvent(event) { events.push(event); },
    allowPump
  });
  return { dispatch, events, get waits() { return waits; } };
}

test('a synchronous owner tick can finish with zero timer turns', async () => {
  for (const fail of [false, true]) {
    const f = fixture(() => {
      const job = Promise.withResolvers();
      return {response:job.promise, pump() {
        if (fail) job.reject(Error('application failure'));
        else job.resolve({status:204});
      }};
    });
    const reply = await f.dispatch({signal:new AbortController().signal});
    assert.equal(reply.status, fail ? 500 : 204);
    assert.equal(f.waits, 0);
    assert.equal(f.events.filter(e => e.type === 'pump').length, 1);
    assert.equal(f.events.at(-1).active, 0);
  }
});

test('each retry yields to the host even when the pump is temporarily blocked', async () => {
  let allowed = 0, ticks = 0;
  const f = fixture(() => {
    const job = Promise.withResolvers();
    return {response:job.promise, pump() {
      if (++ticks === 4) job.resolve({status:200});
    }};
  }, () => ++allowed > 1);
  assert.equal((await f.dispatch({signal:new AbortController().signal})).status, 200);
  assert.equal(ticks, 4);
  assert.equal(f.waits, 4);
});

test('an import posted by the fast tick waits for cancellation before I/O', async () => {
  const controller = new AbortController();
  const posted = Promise.withResolvers();
  let calls = 0;
  const f = fixture((id, methods) => {
    const job = Promise.withResolvers();
    let first = true;
    return {response:job.promise, pump() {
      if (!first) return;
      first = false;
      methods.open(id, 'test').then(job.resolve, job.reject);
      posted.resolve();
    }};
  });
  const result = f.dispatch({signal:controller.signal, execute() { calls++; }});
  await posted.promise;
  assert.equal(f.waits, 0);
  controller.abort();
  assert.deepEqual(await result, {status:499});
  assert.equal(calls, 0);
  assert.equal(f.events.at(-1).queued, 0);
  assert.equal(f.events.at(-1).running, 0);
});


test('default dispatch preserves the timer before a synchronous owner tick', async () => {
  const request = Promise.withResolvers();
  let ticks = 0, waits = 0;
  const dispatch = createDispatcher(async () => ({
    begin: () => ({response:request.promise, pump() { ticks++; request.resolve({status:200}); }}),
    cancel() {}, activeCount: () => 0
  }), {wait: async () => { waits++; await setImmediate(); }});
  assert.equal((await dispatch({signal:new AbortController().signal})).status, 200);
  assert.equal(ticks, 1);
  assert.equal(waits, 2);
  assert.throws(() => createDispatcher(() => {}, {guardedDispatch:'false'}), TypeError);
});
