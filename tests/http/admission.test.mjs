import { createDispatcher } from '../../src/EdgeBridge.Runtime.Mono/dispatch.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFetchHost } from '../../src/EdgeBridge.Cloudflare/worker-host.mjs';

function fixture(options = {}) {
  const events = [], requests = [], tasks = [];
  let boots = 0;
  const dispatch = createDispatcher(async () => {
    boots++;
    return {
      activeCount: () => 0,
      begin(id, request) {
        requests.push(request);
        return {response:Promise.resolve({version:1, status:204, headers:{}, body:''})};
      }
    };
  }, {
    wait: () => Promise.resolve(), maxActive:1,
    onEvent(e) { events.push(e); }, ...options
  });
  const host = createFetchHost(dispatch, () => null, {maxRequestBytes:8});
  const ctx = { waitUntil(task) { tasks.push(task); } };
  return {
    send(body, signal) {
      return host.fetch(new Request('https://sample.invalid/orders', {
        method:'POST', duplex:'half', body, signal
      }), {}, ctx);
    },
    events, requests, tasks,
    get boots() { return boots; }
  };
}

function slowUpload() {
  const entered = Promise.withResolvers(), canceled = Promise.withResolvers();
  const stream = new ReadableStream({
    pull() { entered.resolve(); },
    cancel() { canceled.resolve(); }
  }, {highWaterMark:0});
  return {stream, entered:entered.promise, canceled:canceled.promise};
}

test('only bare dispatcher errors can skip the versioned response codec', async () => {
  async function send(reply) {
    const host = createFetchHost(async () => reply, () => null);
    return host.fetch(new Request('https://sample.invalid/orders'), {}, {waitUntil() {}});
  }
  for (const status of [499,500,503,504]) {
    const response = await send({status});
    assert.equal(response.status,status);
    assert.equal(response.body,null);
  }
  for (const malformed of [{oops:true},{status:201},{status:404},{status:'503'},{status:503,extra:true}]) {
    assert.equal((await send(malformed)).status,500);
  }
  const managed = await send({version:1, status:503, headers:{}, body:btoa('busy')});
  assert.equal(managed.status,503);
  assert.equal(await managed.text(),'busy');
});

test('uploads consume an admission slot before boot and a disconnect releases it', async () => {
  const f = fixture();
  const controller = new AbortController();
  const first = slowUpload();
  const pending = f.send(first.stream, controller.signal);
  await first.entered;
  const second = slowUpload();
  assert.equal((await f.send(second.stream)).status,503);
  assert.equal(second.stream.locked,false);
  controller.abort();
  assert.equal((await pending).status,499);
  await first.canceled;
  assert.equal(f.boots,0);
  assert.deepEqual(f.events.map(e => e.type),['start','cancel','finish']);
  assert.equal(f.events.at(-1).active,0);
  assert.equal((await f.send('123456789')).status,413);
  assert.equal(f.boots,0);
  assert.equal((await f.send('12345678')).status,204);
  assert.equal(f.boots,1);
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].body,btoa('12345678'));
  await Promise.all(f.tasks);
});

test('the dispatch deadline includes reading a stalled body', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout']});
  const f = fixture({timeoutMs:100});
  const first = slowUpload();
  const pending = f.send(first.stream);
  await first.entered;
  t.mock.timers.tick(100);
  assert.equal((await pending).status,504);
  await first.canceled;
  assert.equal(f.boots,0);
  assert.deepEqual(f.events.map(e => e.type),['start','timeout','finish']);
  assert.equal(f.events.at(-1).active,0);
  await Promise.all(f.tasks);
});
