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
  for (const event of trace) {
    if (event[0] === 'return') step++;
    else if (step === 2 && event[0] === 'set' && event[2] === prime) wake = event[1];
  }
  const end = trace.find(([kind, id]) => id === wake && (kind === 'cleared' || kind === 'fired'));
  const outcome = end ? end[0] + '@' + end[3] : wake ? 'no-event' : 'no-matching-set';
  console.log(row.label, prime ?? 'none', keep, gap, outcome, statuses[3], statuses[5]);
}
