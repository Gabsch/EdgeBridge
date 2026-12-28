import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evidence } from '../../tools/compatibility/evidence.mjs';
import { controls } from '../../src/EdgeBridge.Sdk/capabilities.mjs';

const profile = () => JSON.parse(readFileSync(new URL('../providers/mixed.json', import.meta.url), 'utf8'));
const assess = (p, httpClient = false) => evidence({profile:JSON.stringify(p), httpClient}).capabilities;

test('absent observations stay distinct from supplied logs with no recognized diagnostics', () => {
  const {capabilities, diagnostics} = evidence();
  assert.deepEqual(capabilities, {supplied:false, results:[], blocked:false});
  assert.equal(diagnostics.supplied, false);
  const log = [
    'Expected negative control error EB005: recognized',
    'Record: warning IL2104: not a diagnostic',
    'EdgeBridge : warning EB0080: invalid code',
    'ILLink : warning IL2026X: invalid code',
    'warning IL2026 missing separator',
    'error UNKNOWN123: unrecognized'
  ].join('\n');
  assert.deepEqual(evidence({log}).diagnostics, {...diagnostics, supplied:true});
});

test('aggregate distinct diagnostic records without paths, messages, credentials or double-counted summaries', () => {
  const trim = String.raw`C:\sensitive\Data.cs(21,8): Trim analysis warning IL2026: sensitive()`;
  const log = [
    '1>' + trim, '  ' + trim, trim.replace('(21,8)', '(42,9)'),
    '/opt/sensitive.dll : warning IL2104: sensitive',
    'ILLink : Trim analysis error IL2045: sensitive',
    'CSC : warning SYSLIB1030: sensitive',
    'warning IL3050: sensitive', 'error WASM0001: sensitive',
    '  \x1b[31m/tmp/sensitive.targets(11,2): error NETSDK1045:\x1b[0m sensitive',
    'EdgeBridge : warning EB008: https://sensitive',
    '/tmp/sensitive.csproj : error EB009: sensitive'
  ].join('\r\n');
  const result = evidence({log}).diagnostics;
  assert.equal(result.warnings, 6);
  assert.equal(result.errors, 4);
  assert.equal(result.trimWarnings, 3);
  assert.equal(result.trimErrors, 1);
  assert.deepEqual(result.codes.map(row => row.code),
    ['EB008','EB009','IL2026','IL2045','IL2104','IL3050','NETSDK1045','SYSLIB1030','WASM0001']);
  assert.equal(result.codes.find(r => r.code === 'IL2026').count, 2);
  assert.ok(result.codes.every(row => row.action.length > 10));
  assert.doesNotMatch(JSON.stringify(result), /sensitive/);
});

test('retain SDK diagnostic levels, even when a warning becomes an error', () => {
  const log = Array.from({length:11}, (_, i) =>
    '/tmp/EdgeBridge.Sdk.targets(45,5): error EB' + String(i+1).padStart(3,'0') + ': failed').join('\n');
  const result = evidence({log:log + '\nEdgeBridge : warning EB008: inspect'}).diagnostics;
  assert.equal(result.errors, 11);
  assert.equal(result.codes.length, 12);
  assert.deepEqual(result.codes.filter(r => r.code === 'EB008').map(r => r.level), ['error','warning']);
});

test('capability evidence keeps exact SDK scope, route indexes and launcher opt-in', () => {
  const p = profile();
  const baseline = assess(p);
  assert.equal(baseline.supplied, true);
  assert.deepEqual(baseline.results.map(r => [r.route, r.status]), [
    [1,'verified'],[2,'unknown'],[2,'needs-configuration'],[2,'unsupported']
  ]);
  assert.doesNotMatch(JSON.stringify(baseline), /catalog|public-http|example|service-binding|synthetic-01/);
  const first = profile => assess(profile).results[0];
  for (const [field, value] of Object.entries({
    deployment:'different',revision:'older',runtime:'older',ingress:'private',
    method:'POST',path:'/different',policy:'different'
  })) {
    const changed = profile();
    changed.evidence[0][field] = value;
    assert.equal(first(changed).status, 'unknown', field);
    assert.equal(first(changed).evidence, null);
    assert.equal(assess(changed).blocked, true);
  }
  p.evidence[0].passed.pop();
  assert.equal(first(p).status, 'unknown');
  assert.equal(first(p).evidence, 1);
  p.routes[0].requests[0].feature = p.evidence[0].feature = 'httpOrigin';
  p.evidence[0].passed = controls.httpOrigin;
  assert.equal(first(p).status, 'needs-configuration');
  assert.equal(assess(p, true).results[0].status, 'verified');
});

test('reject invalid, duplicate or unbounded inputs with fixed errors', () => {
  const p = profile();
  p.evidence.push({...p.evidence[0], run:'sensitive'});
  const duplicate = JSON.stringify(profile()).replace('"schema":1', '"schema":2,"schema":1');
  for (const input of [
    {profile:JSON.stringify(p)}, {profile:duplicate}, {profile:'{"sensitive":'},
    {profile:' '.repeat(256 * 1024) + JSON.stringify(profile())},
    {log:'\0sensitive'}, {log:'ü'.repeat(4 * 1024 * 1024 + 1)}, {log:{}}, {httpClient:'false'}
  ]) {
    assert.throws(() => evidence(input), error => !/sensitive/.test(error.message));
  }
});
