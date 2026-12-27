// Instrument the real Worker through its factory. Shared observations contain
// only numbers and strings. No request, I/O handle or barrier promise escapes.
import { createWorker } from './index.js';

const events = [], barriers = [], acknowledgments = [];
let active = 0, attempts = 0, worker;

function observedWorker(scenario) {
  return createWorker({
    onEvent(event) {
      active = event.active;
      if (event.type !== 'pump') events.push(event);
    },
    async prepare() {
      const attempt = ++attempts;
      for (let i = 0; active < 8 && i < 2000; i++) await scheduler.wait(1);
      barriers.push(active);
      if (active !== 8) throw Error('Startup barrier missed');
      if (scenario === 'persistent' || (scenario === 'transient' && attempt === 1)) {
        throw Error('Injected preflight failure');
      }
    },
    hostStarted() {
      // Entered from C# after WebApplication.StartAsync.
      acknowledgments.push(active);
      if (scenario === 'managed') throw Error('Injected host acknowledgment failure');
    }
  });
}

export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname === '/trace') {
      return Response.json({ events, barriers, acknowledgments, attempts });
    }
    worker ??= observedWorker(env.SCENARIO);
    return worker.fetch(request, env, ctx);
  }
};
