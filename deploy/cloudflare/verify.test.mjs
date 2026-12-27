import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { modules, sha256, verifyFiles, verifyPair } from './verify.mjs';

const id = 'a107846a-b86d-4372-9b41-8de6edb8f296';
function sample() {
  return [['Edge37', '73EGDE'], ['Worker92', '29REKROW']].map(([input, output], i) => ({
    status: 200,
    body: {
      framework: '.NET 10.0.16', rid: 'browser-wasm', architecture: 'Wasm', assemblyId: id,
      input, output, asyncOutput: '7' + output, seq: i * 3 + 1,
      route: { status: 200, scope: i + 1, disposals: 1, input, output: '7' + output }
    }
  }));
}

test('two synthetic captures match and unrecognized fields stay private', () => {
  const pair = sample();
  pair[1].hostname = 'remove-me.invalid';
  pair[1].body.debug = { extra: 'remove-me' };
  pair[1].body.route.note = 'remove-me';
  assert.deepEqual(verifyPair(pair, id, true), sample());
});
test('a remote isolate can reset its sequence and scope counters', () => {
  const pair = sample();
  pair[1].body.route.scope = 1;
  pair[1].body.seq = 1;
  assert.throws(() => verifyPair(pair, id, true), /Repeated local scope/);
  assert.deepEqual(verifyPair(pair, id), pair);
});
test('local replay requires a valid expected MVID', () => {
  assert.throws(() => verifyPair(sample(), null));
  assert.throws(() => verifyPair(sample(), '00000000-0000-0000-0000-000000000000'));
  assert.throws(() => verifyPair(sample(), 'f107846a-b86d-4372-9b41-8de6edb8f296'));
});
for (const [label, mutate] of Object.entries({
  'missing response': p => p.pop(),
  'duplicate challenge': p => {p[1] = p[0];},
  'wrong order': p => p.reverse(),
  'HTTP error': p => {p[0].status = 500;},
  'wrong ID': p => {p[1].body.assemblyId = 'c107846a-b86d-4372-9b41-8de6edb8f296';},
  'wrong runtime': p => {p[1].body.rid = 'linux-x64';},
  'missing route': p => {p[0].body.route = null;},
  'wrong route status': p => {p[1].body.route.status = 404;},
  'crossed response': p => {p[0].body.route.input = 'Worker92';},
  'wrong sync': p => {p[1].body.output = 'invalid';},
  'wrong async': p => {p[1].body.asyncOutput = 'invalid';},
  'wrong endpoint output': p => {p[1].body.route.output = 'invalid';},
  'noninteger scope': p => {p[0].body.route.scope = 1.5;},
  'missing scope': p => {delete p[0].body.route.scope;},
  'zero disposals': p => {p[0].body.route.disposals = 0;},
  'double disposal': p => {p[0].body.route.disposals = 2;}
})) {
  test('reject ' + label, () => {
    const pair = sample();
    mutate(pair);
    assert.throws(() => verifyPair(pair, id));
  });
}
test('only the seven unchanged modules enter the package', t => {
  const dir = mkdtempSync(join(tmpdir(), 'edgebridge-preflight-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const files = modules.map(name => {
    writeFileSync(join(dir, name), name);
    return { name, bytes: name.length, sha256: sha256(name) };
  });
  verifyFiles(dir, files);
  writeFileSync(join(dir, 'README.md'), 'Wrangler');
  assert.throws(() => verifyFiles(dir, files));
  verifyFiles(dir, files, true);
  writeFileSync(join(dir, 'mono.wasm'), 'Xono.wasm');
  assert.throws(() => verifyFiles(dir, files, true), /hash/);
});
test('direct package defaults to no public URLs, no routes and no bundling', () => {
  const config = JSON.parse(readFileSync(new URL('./wrangler.json', import.meta.url)));
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.equal(config.route, undefined);
  assert.equal(config.no_bundle, true);
  assert.equal(config.find_additional_modules, true);
  assert.deepEqual(config.compatibility_flags, []);
});
