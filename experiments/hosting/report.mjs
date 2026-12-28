// Summarize an entire control run. Do not make a known failure a requirement.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { controls } from './timers.mjs';

const file = process.argv[2] ?? new URL('./timer-controls.jsonl', import.meta.url);
const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
assert.equal(rows.length, 2 * controls.length);
console.log('mode / prime ms / hold / gap ms / observed wake / delay / cancel');
for (const [index, row] of rows.entries()) {
  const { control, trace, observations, deadlines } = row;
  assert.equal(row.role, 'timers');
  assert.equal(row.label, index % 2 ? 'workerd+node' : 'workerd');
  assert.deepEqual(control, controls[Math.floor(index / 2)]);
  const { prime, keep, gap = 0 } = control;
  const statuses = observations.map(o => o.status);
  assert.deepEqual(observations.map(o => o.path), [
    '/last', '/delay/100', prime === null ? '/last' : '/prime/' + prime,
    '/delay/100', '/last', '/cancel/100', '/last'
  ]);
  assert.deepEqual(trace.filter(e => e[0] === 'return').map(e => e[1]), statuses);
  assert.equal(deadlines, statuses.filter(s => s === 504).length);
  for (const [i, status] of statuses.entries())
    assert.ok(status === 200 || ((i === 3 || i === 5) && status === 504));

  let step = 0, wake;
  const timers = new Map(), seen = new Set();
  for (const [kind, id, delay, elapsed] of trace) {
    if (kind === 'return') { step++; continue; }
    assert.ok(['set', 'cleared', 'fired'].includes(kind));
    assert.ok(Number.isSafeInteger(id) && id > 0 && Number.isFinite(delay) && delay >= 0);
    assert.ok(Number.isFinite(elapsed) && elapsed >= 0);
    if (kind === 'set') {
      assert.ok(!seen.has(id));
      seen.add(id);
      timers.set(id, delay);
      if (step === 2 && delay === prime) wake = id;
    } else {
      assert.equal(timers.get(id), delay);
      timers.delete(id);
    }
  }
  assert.ok(seen.size > 0, 'Missing timer observations');
  const end = trace.find(([kind, id]) => id === wake && (kind === 'cleared' || kind === 'fired'));
  const outcome = end ? end[0] + '@' + end[3] : wake ? 'no-event' : 'no-matching-set';
  console.log(row.label, prime ?? 'none', keep, gap, outcome, statuses[3], statuses[5]);
}
