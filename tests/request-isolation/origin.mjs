// Local service binding. Only inert state is shared between origin requests.
const calls = new Map();
const released = new Set();
const held = new Set(['SlowA', 'Twin', 'FaultA']);

async function waitFor(condition, label) {
  for (let turn = 0; turn < 6000; turn++) {
    if (condition()) return;
    await scheduler.wait(1);
  }
  throw Error('Barrier timed out: ' + label);
}

export default {
  async fetch(request) {
    const [, op, key] = new URL(request.url).pathname.split('/');
    if (op === 'counts') return Response.json(Object.fromEntries(calls));
    if (op === 'ready') {
      await waitFor(() => calls.get(key) === 1, 'ready ' + key);
      return new Response('ready');
    }
    if (op === 'release') {
      if (!calls.has(key) || released.has(key)) throw Error('Invalid release ' + key);
      released.add(key);
      return new Response('released');
    }
    if (op !== 'io' || !key) throw Error('Unknown origin request');
    const order = (calls.get(key) ?? 0) + 1;
    calls.set(key, order);
    if (held.has(key) && order === 1) {
      await waitFor(() => released.has(key), 'release ' + key);
    }
    if (key === 'FaultA') return new Response('synthetic outage', { status: 503 });
    return new Response('origin/' + key + '/' + order);
  }
};
