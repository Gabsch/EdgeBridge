import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, validateOrders } from './stage.mjs';
import { capturePair, checkOrders } from './capture.mjs';
import { sha256 } from './verify.mjs';
import { verifyPackage } from './wrangler.mjs';

const suffix = 'a0b1c2d3e4f5';
const flags = ['new_module_registry', 'enable_request_signal'];

test('the three private configs isolate the lab, inventory and SDK flags', () => {
  const lab = config('lab', suffix);
  const orders = config('orders', suffix);
  const inventory = config('inventory', suffix);
  for (const cfg of [lab, orders, inventory]) {
    assert.equal(cfg.workers_dev, false);
    assert.equal(cfg.preview_urls, false);
    assert.equal(cfg.no_bundle, true);
    assert.equal(cfg.find_additional_modules, true);
    for (const name of ['route', 'routes', 'build', 'account_id', 'vars']) assert.ok(!(name in cfg));
  }
  assert.deepEqual(lab.compatibility_flags, []);
  assert.deepEqual(orders.compatibility_flags, flags);
  assert.deepEqual(orders.rules[0].globs, ['*.js', '*.mjs']);
  assert.deepEqual(orders.services, [{binding:'ORIGIN', service:inventory.name}]);
  assert.ok(!lab.services && !inventory.services);
  assert.throws(() => config('public', suffix));
  assert.throws(() => config('orders', '../invalid'));
});

test('reject a wrong Orders build, changed flags, extra files and symlink substitutions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'edgebridge-orders-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const files = ['index.js', 'dispatch.mjs', 'mono.wasm'].map(name => {
    writeFileSync(join(dir, name), name);
    return {name, bytes:name.length, sha256:sha256(name)};
  });
  const info = {mode:'consumer', main:'Warehouse.Orders.Worker', entry:'index.js',
    compatibilityDate:'2026-01-01', compatibilityFlags:flags, assemblies:['SharedApi.wasm'], files};
  validateOrders(dir, info);
  for (const update of [{mode:'sample'}, {main:'MonoLab'}, {compatibilityDate:'2025-01-01'},
    {compatibilityFlags:[]}, {assemblies:[]}, {files:[...files,files[0]]},
    {assemblies:[...info.assemblies,'Microsoft.AspNetCore.Server.Kestrel.Core.wasm']}])
    assert.throws(() => validateOrders(dir, {...info, ...update}));
  const extra = join(dir, '.dev.vars');
  writeFileSync(extra, 'synthetic');
  assert.throws(() => validateOrders(dir, info));
  rmSync(extra);
  const file = join(dir, 'index.js');
  writeFileSync(file, 'index.xy');
  assert.throws(() => validateOrders(dir, info));
  rmSync(file);
  symlinkSync('mono.wasm', file);
  assert.throws(() => validateOrders(dir, info));
});

test('binding helper uses two fixed requests and projects only allowed fields', async () => {
  const id = 'a107846a-b86d-4372-9b41-8de6edb8f296';
  const calls = [];
  const LAB = {async fetch(url) {
    calls.push(url);
    const input = new URL(url).searchParams.get('q');
    const output = [...input].reverse().join('').toUpperCase();
    return Response.json({input, output, asyncOutput:'7' + output, seq:1, assemblyId:id,
      framework:'.NET 10.0.16', rid:'browser-wasm', architecture:'Wasm', extra:'discard',
      route:{input, output:'7' + output, status:200, scope:1, disposals:1, other:'discard'}});
  }};
  const result = await capturePair({LAB}, id);
  assert.deepEqual(calls, ['https://probe.invalid/verify?q=Edge37', 'https://probe.invalid/verify?q=Worker92']);
  assert.doesNotMatch(JSON.stringify(result), /discard|probe.invalid/);
  await assert.rejects(capturePair({LAB}, '00000000-0000-0000-0000-000000000000'));
  await assert.rejects(capturePair({LAB:{fetch:() => new Response('login')}}, id));
});

test('orders closure rejects a silent fallback and a missing binding', async () => {
  await assert.rejects(checkOrders({ORDERS:{fetch:() => Response.json({})}}), /Empty POST/);
  await assert.rejects(checkOrders({ORDERS:{fetch:url => url.endsWith('/valid')
    ? new Response(null, {status:405, headers:{allow:'GET'}})
    : Response.json({error:'inventory unavailable'}, {status:502})}}), /Unexpected order status/);
});

test('dry-run evidence requires unchanged output, the compiled module and the declared binding', t => {
  const dir = mkdtempSync(join(tmpdir(), 'edgebridge-wrangler-test-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const server = join(dir, 'server'), output = join(dir, 'output');
  const cfg = config('orders', suffix), names = ['index.js', 'mono.wasm'];
  for (const folder of [server, output]) {
    mkdirSync(folder);
    for (const name of names) writeFileSync(join(folder, name), name);
  }
  writeFileSync(join(output, 'README.md'), 'Wrangler');
  const log = [
    '│ mono.wasm │ compiled-wasm │',
    'Total Upload: 0.02 KiB / gzip: 0.03 KiB',
    'env.ORIGIN (' + cfg.services[0].service + ') Worker',
    '--dry-run: exiting now.'
  ].join('\n');
  const check = value => verifyPackage({server, names, cfg}, output, value);
  const result = check(log);
  assert.deepEqual(result, {uploadKiB:0.02, gzipKiB:0.03,
    moduleHashes:{'index.js':sha256('index.js'), 'mono.wasm':sha256('mono.wasm')}});
  assert.ok(!JSON.stringify(result).includes(suffix));
  for (const marker of ['compiled-wasm', 'Total Upload', suffix, '--dry-run'])
    assert.throws(() => check(log.replace(marker, 'missing')));
  writeFileSync(join(output, 'index.js'), 'other.js');
  assert.throws(() => check(log));
  writeFileSync(join(output, 'index.js'), 'index.js');
  writeFileSync(join(output, 'other.js'), 'unexpected');
  assert.throws(() => check(log));
});
