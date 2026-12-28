import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPublicStall } from '../request-isolation/runner.mjs';

// The legacy diagnostic has no private pump. The production owner driver
// must always finish the entire test and cannot use this alternative.
function sample(late) {
  const keys = ['Warm'];
  if (late) keys.push('SlowA', 'FastB', 'RecoverSlowA', 'Twin', 'Twin', 'RecoverTwin', 'FaultA', 'NormalB');
  const trace = [], entries = {}, scopes = new Set();
  const event = (id, type, op) => ({ id, type, op, active: type === 'finish' ? 0 : 1,
    queued: 0, running: 0, managed: 0 });
  for (const [i, key] of keys.entries()) {
    const id = String(i);
    entries[key] = (entries[key] ?? 0) + 1;
    scopes.add(i + 1);
    trace.push(event(id, 'start'), event(id, 'dispatch'), event(id, 'enqueue', 'open'), event(id, 'run', 'open'));
    if (key !== 'FaultA') trace.push(event(id, 'enqueue', 'read'), event(id, 'run', 'read'));
    trace.push(event(id, 'finish'));
  }
  for (const step of ['start', 'dispatch', 'timeout', 'retire', 'finish']) trace.push(event('last', step));
  trace.at(-1).managed = 1;
  keys.push(late ? 'RecoverFaultA' : 'SlowA');
  return { requests: keys.map(k => '/api/io/' + k), trace, entries, scopes, live: 0, blocked: 0 };
}

test('legacy stall requires a drained prefix and a lone retirement before any I/O', () => {
  for (const late of [false, true]) {
    checkPublicStall(sample(late));
    for (const mutate of [
      r => r.requests.shift(), r => r.scopes.delete(1), r => r.trace.splice(2, 1),
      r => r.entries.Extra = 1, r => r.trace.at(-6).managed = 1, r => r.trace.at(-5).active = 2,
      r => r.trace.at(-4).queued = 1, r => r.trace.at(-3).type = 'cancel',
      r => r.trace.at(-2).type = 'enqueue', r => r.trace.at(-1).managed = 0, r => r.live++
    ]) {
      const bad = sample(late);
      mutate(bad);
      assert.throws(() => checkPublicStall(bad));
    }
  }
});
