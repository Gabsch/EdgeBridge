// Check consistency of the published records offline. No network or deploy credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const json = name => JSON.parse(read(name));
const receipt = json('publication.json');
const observed = json('hosted-verification.json');
const manifest = json('site-build.json');
const replay = read('archive-replay.txt');
const local = JSON.parse(replay.match(/^end-to-end (.+)$/m)[1]);

assert.equal(receipt.deployment_status, 'succeeded');
assert.equal(receipt.observation, 'hosted-verification.json');
assert.equal(receipt.application_mvid_from_local_archive_replay, local.assemblyId);
assert.match(replay, /\[ PASS \] runner/);
for (const key of ['framework', 'architecture', 'rid', 'assemblyId']) {
  assert.equal(observed[key], local[key], key);
}
assert.equal(observed.path, '/?q=' + observed.input);
assert.notEqual(local.input, observed.input);
for (const sample of [observed, local]) {
  const expected = [...sample.input].reverse().join('').toUpperCase();
  assert.equal(sample.output, expected);
  assert.equal(sample.asyncOutput, '7' + expected);
  assert.equal(sample.route.output, sample.asyncOutput);
  assert.equal(sample.route.status, 200);
  assert.equal(sample.route.disposals, 1);
  assert.ok(Number.isSafeInteger(sample.route.scope) && sample.route.scope > 0);
}
assert.equal(manifest.files.length, 7);
assert.equal(manifest.assemblies.length, 65);
assert.ok(manifest.assemblies.some(name => name.startsWith('Microsoft.AspNetCore.Hosting.')));
assert.ok(!manifest.assemblies.some(name => /Kestrel/i.test(name)));
const app = manifest.assemblies.filter(name => name.startsWith('MonoLab.'));
assert.equal(app.length, 1);
const failure = read('archive-negative.txt');
assert.ok(failure.includes('Unrecognized boot asset assembly ' + app[0]));
assert.match(failure, /HTTP 500/);
assert.equal(read('site-burst.txt').match(/Burst 8: 256 distinct scopes verified/g)?.length, 2);
console.log('Offline record check passed. Hosted observation matches local replay ID ' + local.assemblyId);

await import('./qualification/check.mjs');
await import('./private-pressure/check.mjs');
