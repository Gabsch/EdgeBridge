import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';

export const controls = [
  { prime: 35, keep: true }, { prime: 35, keep: false }, { prime: 35, keep: true },
  { prime: null, keep: false }, { prime: 350, keep: false },
  { prime: 35, keep: false, gap: 140 }, { prime: 35, keep: true, gap: 140 },
  { prime: 900, keep: false }, { prime: 900, keep: false, gap: 650 },
  { prime: 900, keep: false, gap: 850 }, { prime: 900, keep: false, gap: 1050 }
];

export function wrapper({ keep }) {
  return `import { events } from './trace.mjs';
    import { createWorker } from './index.js';
    const app = createWorker({timeoutMs:2500, graceMs:400});
    export default {
      async fetch(req, env, ctx) {
        const path = new URL(req.url).pathname;
        if (path === '/trace') return Response.json(events.splice(0));
        if (${keep} && path === '/prime/35') ctx.waitUntil(scheduler.wait(900));
        const response = await app.fetch(req, env, ctx);
        events.push(['return', response.status]);
        return response;
      }
    };`;
}

export async function timers(send, { worker, control }) {
  const observations = [];
  const prime = control ? control.prime : 35;
  for (const [path, expected] of [
    ['/last', 'healthy'], ['/delay/100', 'waited'],
    prime === null ? ['/last', 'healthy'] : ['/prime/' + prime, 'primed'],
    ['/delay/100', 'waited'], ['/last', 'healthy'], ['/cancel/100', 'managed'], ['/last', 'healthy']
  ]) {
    const start = Date.now();
    const { status, text } = await send(path);
    if (worker && observations.length > 2 && status === 504 && (expected === 'managed' || expected === 'waited')) {
      assert.equal(text, '');
    } else {
      assert.equal(status, 200);
      assert.equal(text, expected);
    }
    observations.push({ path, status, ms: Date.now() - start });
    if (control?.gap && observations.length === 3) await pause(control.gap);
  }
  let trace;
  if (control) {
    const result = await send('/trace');
    assert.equal(result.status, 200);
    trace = JSON.parse(result.text);
    assert.deepEqual(trace.filter(([kind]) => kind === 'return').map(e => e[1]),
      observations.map(r => r.status));
    assert.ok(trace.some(([kind]) => kind === 'fired'));
  }
  return { observations, deadlines: observations.filter(r => r.status === 504).length, trace };
}
