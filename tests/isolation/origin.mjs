// A distinct service, one local isolate. Only inert state crosses requests.
// No foreign Promise resolver, Response or stream is used for coordination.
const reached = new Set();
const open = new Set();
async function until(set, key) {
  for (let turn = 0; turn < 1500; turn++) {
    if (set.has(key)) return;
    await scheduler.wait(1);
  }
  throw Error('Barrier timed out: ' + key);
}
export default {
  async fetch(request) {
    const [, op, key] = new URL(request.url).pathname.split('/');
    if (op === 'stream') return new Response('body-' + key);
    if (op === 'blocked') {
      reached.add('blocked' + key);
      await scheduler.wait(2000);
      return new Response('Should have been canceled', { status: 504 });
    }
    if (op === 'enter') {
      if (key === 'CancelA') await until(reached, 'blocked' + key);
      reached.add(key);
      if (key.endsWith('A')) await until(open, key);
      if (key === 'FaultA') return new Response('expected fault', { status: 503 });
      return new Response(key + '7');
    }
    if (op === 'ready') await until(reached, key);
    else if (op === 'release') open.add(key);
    else throw Error('Unknown operation');
    return new Response('ok');
  }
};
