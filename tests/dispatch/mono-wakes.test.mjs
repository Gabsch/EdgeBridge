import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installMonoWakes } from '../../src/EdgeBridge.Runtime.Mono/mono-wakes.mjs';
import { wakeNames } from '../../src/EdgeBridge.Sdk/validate.mjs';

const names = { timer: 'tick', background: 'jobs' };

function fixture() {
  let time = 0;
  const calls = [];
  const Module = {
    safeSetTimeout(...args) { calls.push([this, ...args]); return 42; }
  };
  const hooks = installMonoWakes({Module}, names, () => time);
  return { ...hooks, Module, calls, add: ms => { time += ms; } };
}

test('packaging derives local symbols and rejects ambiguous or changed callbacks', () => {
  const script = [
    'M.safeSetTimeout(mono_wasm_schedule_timer_tick,d)',
    'M.safeSetTimeout(otherName,0)',
    'function mono_wasm_schedule_timer_tick(){a.mono_wasm_execute_timer()}',
    'function otherName(){a.mono_background_exec()}'
  ].join('\n');
  assert.deepEqual(wakeNames(script), {timer:'mono_wasm_schedule_timer_tick', background:'otherName'});
  for (const bad of [script + script, script.replace('exec()', 'other()'), script.replace(',0)', ',5)'),
    script.replace('execute_timer()', 'no()')]) assert.throws(() => wakeNames(bad), /callback/);
  assert.throws(() => installMonoWakes({}, names), /contract/);
});

test('one rearmable wake survives the end of one caller and the next idle gap', () => {
  const f = fixture();
  const fired = [];
  assert.equal(f.Module.safeSetTimeout(function tick() { fired.push('superseded'); }, 900), undefined);
  f.add(650);
  f.Module.safeSetTimeout(function tick() { fired.push('current'); }, 100);
  f.add(99);
  f.advance();
  assert.deepEqual(fired, []);
  f.add(1);
  f.advance();
  f.add(201);
  f.advance();
  assert.deepEqual(fired, ['current']);
  assert.deepEqual(f.calls, []);
});

test('both SDK callbacks can rearm without recursion or unbounded work on one turn', () => {
  const f = fixture(), seen = [];
  function tick() {
    seen.push('timer');
    f.Module.safeSetTimeout(tick, 0);
  }
  function jobs() {
    seen.push('jobs');
    f.Module.safeSetTimeout(jobs, 0);
  }
  f.Module.safeSetTimeout(tick, 0);
  assert.equal(f.Module.safeSetTimeout(jobs, 0), true);
  f.Module.safeSetTimeout(jobs, 0);
  f.advance();
  assert.deepEqual(seen, ['timer', 'jobs']);
  f.advance();
  assert.deepEqual(seen, ['timer', 'jobs', 'timer', 'jobs']);
  assert.deepEqual(f.calls, []);
});

test('a timer posting new background work cannot execute it on the same turn', () => {
  const f = fixture();
  let called = 0;
  f.Module.safeSetTimeout(function tick() {
    f.Module.safeSetTimeout(function jobs() { called++; }, 0);
  }, 0);
  f.advance();
  assert.equal(called, 0);
  f.advance();
  f.advance();
  assert.equal(called, 1);
});

test('unrelated SDK callbacks retain their receiver, arguments and handle', () => {
  const f = fixture();
  const socket = () => {};
  assert.equal(f.Module.safeSetTimeout(socket, 0, 'extra'), 42);
  assert.deepEqual(f.calls, [[f.Module, socket, 0, 'extra']]);
  assert.throws(() => f.Module.safeSetTimeout(function tick() {}, NaN), /delay/);
});

test('asynchronous startup can progress, fail and abort with no live request owner', async () => {
  const f = fixture();
  const abort = new AbortController();
  const entry = Promise.withResolvers();
  f.Module.safeSetTimeout(function tick() { entry.resolve(7); }, 3);
  assert.equal(await f.duringStartup(entry.promise, abort.signal, async () => f.add(1)), 7);
  await assert.rejects(f.duringStartup(Promise.reject(Error('entry')), abort.signal), /entry/);
  let turned = 0;
  await assert.rejects(f.duringStartup(new Promise(() => {}), abort.signal, async () => {
    turned++;
    abort.abort();
  }), { name: 'AbortError' });
  assert.equal(turned, 1);
});
