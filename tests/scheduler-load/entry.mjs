import guardedDispatch from './policy.json';
import { createWorker } from './index.js';

// Observe only. The production driver still owns the request, timer and I/O.
// Date.now advances at workerd I/O turns. Intervals are coarse wall time.
const owners = new Map();
let last;
const worker = createWorker({
  timeoutMs: 3000, guardedDispatch,
  onEvent(e) {
    const {type, id, op} = e;
    if (type === 'start') owners.set(id, {ticks:0, queue:[], order:[]});
    const row = owners.get(id);
    if (type === 'dispatch') row.dispatch = Date.now();
    if (type === 'pump' && ++row.ticks === 1) row.first = Date.now() - row.dispatch;
    if (type === 'enqueue') row.enqueued = Date.now();
    if (type === 'run') {
      row.queue.push(Date.now() - row.enqueued);
      row.order.push(op);
    }
    if (['retire', 'cancel', 'timeout'].includes(type)) row[type] = true;
    if (type === 'finish') {
      row.done = true;
      last = [e.active, e.queued, e.running, e.managed];
    }
  }
});

export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname === '/stats')
      return Response.json({rows:[...owners.values()], last});
    return worker.fetch(request, env, ctx);
  }
};
