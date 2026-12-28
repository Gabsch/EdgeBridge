import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createDispatcher } from '../../src/EdgeBridge.Runtime.Mono/dispatch.mjs';

function fixture(overrides, options = {}) {
  const events = [];
  let imports, boots = 0;
  const dispatch = createDispatcher(async methods => {
    boots++;
    imports = methods;
    return {
      begin(id, request) {
        const response = overrides.dispatch?.(id, request) ?? Promise.resolve({ status: 204 });
        return { response, pump() {} };
      },
      activeCount() { return 0; },
      cancel() {},
      ...overrides
    };
  }, {
    wait: () => setImmediate(),
    onEvent(event) { if (event.type !== 'pump') events.push(event); },
    ...options
  });
  return {
    events,
    get imports() { return imports; },
    get boots() { return boots; },
    run(signal = new AbortController().signal, execute = () => { throw Error('Unexpected origin I/O'); }) {
      return dispatch({ signal, execute });
    }
  };
}

test('a pre-aborted request cannot trigger startup', async () => {
  const f = fixture();
  assert.equal((await f.run(AbortSignal.abort())).status, 499);
  assert.equal(f.boots, 0);
  assert.deepEqual(f.events, []);
});

test('one slot per owner, bounded admission and no imports from completed owners', async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let owner;
  const f = fixture({
    async dispatch(id) {
      owner = id;
      const body = await f.imports.open(id, 'test');
      return { status: 200, body };
    }
  }, { maxActive: 1 });
  const a = f.run(undefined, () => {
    entered.resolve();
    return release.promise;
  });
  await entered.promise;
  assert.equal((await f.run()).status, 503);
  await assert.rejects(f.imports.read(owner), /pending operation/);
  await assert.rejects(f.imports.read('test'), /Inactive/);
  release.resolve('done');
  assert.deepEqual(await a, { status: 200, body: 'done' });
  await assert.rejects(f.imports.read(owner), /Inactive/);
  assert.equal((await f.run(undefined, () => 'again')).status, 200);
  assert.equal(f.boots, 1);
});

test('cancel before the owner turn rejects the queued import without touching the service', async () => {
  const controller = new AbortController();
  const posted = Promise.withResolvers();
  let canceled, owner, calls = 0;
  const f = fixture({
    async dispatch(id) {
      owner = id;
      const pending = f.imports.open(id, 'queued');
      posted.resolve();
      await pending;
      throw Error('Queued operation unexpectedly resolved');
    },
    cancel(id) { canceled = id; }
  });
  const a = f.run(controller.signal, () => calls++);
  await posted.promise;
  controller.abort();
  assert.equal((await a).status, 499);
  assert.equal(canceled, owner);
  assert.equal(calls, 0);
  assert.equal(f.events.at(-1).queued, 0);
});

test('a late callback is tracked through cancellation and cannot satisfy the next request', async () => {
  const controller = new AbortController();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let ownerSignal, canceled, accepted = [];
  const f = fixture({
    async dispatch(id) {
      const body = await f.imports.open(id, 'same');
      accepted.push(body);
      return { status: 200, body };
    },
    cancel(id) { canceled = id; }
  });
  const a = f.run(controller.signal, (op, value, signal) => {
    ownerSignal = signal;
    entered.resolve();
    return release.promise;
  });
  await entered.promise;
  controller.abort();
  assert.ok(ownerSignal.aborted);
  await assert.rejects(f.imports.read(canceled), /Inactive/);
  assert.deepEqual(await f.run(undefined, () => 'B'), { status: 200, body: 'B' });
  assert.equal(f.events.at(-1).running, 1);
  assert.equal(f.events.at(-1).active, 1);
  release.resolve('late A');
  assert.equal((await a).status, 499);
  assert.deepEqual(accepted, ['B']);
  assert.equal(f.events.at(-1).running, 0);
  assert.equal(f.events.at(-1).active, 0);
});

test('the request deadline cancels cooperative work and preserves the isolate', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const entered = Promise.withResolvers();
  let calls = 0;
  const f = fixture({
    async dispatch(id) {
      if (++calls === 1) await f.imports.open(id, 'deadline');
      return { status: 204 };
    }
  });
  const a = f.run(undefined, (op, value, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    entered.resolve();
  }));
  await entered.promise;
  t.mock.timers.tick(10000);
  assert.equal((await a).status, 504);
  assert.equal(f.events.at(-1).running, 0);
  assert.equal((await f.run()).status, 204);
});

test('a stalled managed dispatch retires the instance after the cancellation grace period', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const entered = Promise.withResolvers();
  const f = fixture({
    dispatch() { entered.resolve(); return new Promise(() => {}); },
    activeCount() { return 1; }
  });
  const a = f.run();
  await entered.promise;
  t.mock.timers.tick(10000);
  t.mock.timers.tick(1000);
  assert.equal((await a).status, 504);
  assert.equal(f.events.at(-2).type, 'retire');
  assert.equal(f.events.at(-1).managed, 1);
  assert.equal((await f.run()).status, 503);
  assert.equal(f.boots, 1);
});

test('abandoning a cold start bounds its shared lifetime even when preflight never completes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const entered = Promise.withResolvers();
  let background;
  const dispatch = createDispatcher(() => assert.fail('Unexpected Mono initialization'), {
    prepare() { entered.resolve(); return new Promise(() => {}); }
  });
  const request = new AbortController();
  const a = dispatch({ signal: request.signal, keepAlive: task => { background = task; } });
  await entered.promise;
  request.abort();
  assert.equal((await a).status, 499);
  t.mock.timers.tick(10000);
  await background;
  assert.equal((await dispatch({ signal: new AbortController().signal })).status, 503);
});

test('a throwing managed cancellation callback cannot strand the origin operation', async () => {
  const request = new AbortController();
  const entered = Promise.withResolvers();
  let origin;
  const f = fixture({
    async dispatch(id) { await f.imports.open(id, 'test'); },
    cancel() { throw Error('Callback failed'); }
  });
  const a = f.run(request.signal, (op, value, signal) => new Promise((resolve, reject) => {
    origin = signal;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    entered.resolve();
  }));
  await entered.promise;
  request.abort();
  assert.equal((await a).status, 499);
  assert.ok(origin.aborted);
  assert.equal(f.events.at(-1).running, 0);
  assert.equal((await f.run()).status, 503);
});

test('application abort is consumed by the owner, drains running I/O and leaves neighbors alone', async () => {
  const started = Promise.withResolvers(), aborted = Promise.withResolvers();
  let first, canceled, count = 0;
  const f = fixture({
    async dispatch(id) {
      if (++count === 1) {
        first = id;
        await f.imports.open(id, 'blocked');
        throw Error('Canceled operation succeeded');
      }
      if (count === 2) {
        f.imports.abort(first);
        assert.equal(canceled, undefined, 'Cancel re-entered the managed runtime from a different owner');
        await aborted.promise;
      }
      return { status: 200, body: await f.imports.open(id, 'other') };
    },
    cancel(id) { canceled = id; }
  });
  const a = f.run(undefined, (op, value, signal) => {
    started.resolve();
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => {
      aborted.resolve();
      reject(Error('canceled'));
    }, {once:true}));
  });
  await started.promise;
  const b = f.run(undefined, () => 'neighbor');
  assert.deepEqual(await a, {status:499});
  assert.equal(first, canceled);
  assert.deepEqual(await b, {status:200, body:'neighbor'});
  f.imports.abort(first);
  assert.deepEqual(await f.run(undefined, () => 'recovered'), {status:200, body:'recovered'});
  const last = f.events.at(-1);
  assert.deepEqual([last.active, last.queued, last.running, last.managed], [0,0,0,0]);
  assert.equal(f.events.some(e => e.type === 'retire'), false);
});

test('application abort suppresses queued work and a nominal reply', async () => {
  let calls = 0;
  const f = fixture({
    async dispatch(id) {
      const queued = f.imports.open(id, 'unused');
      f.imports.abort(id);
      await queued.catch(() => {});
      return {status:200, body:'hidden'};
    }
  });
  assert.deepEqual(await f.run(undefined, () => calls++), {status:499});
  assert.equal(calls, 0);
  assert.equal(f.events.at(-1).queued, 0);
});
