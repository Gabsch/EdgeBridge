// Local staging, optional Wrangler dry run and workerd replay. Never deploy.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sha256, verifyFiles, verifyPair } from './verify.mjs';
import { dryRun } from './wrangler.mjs';

const root = import.meta.dirname;
const date = '2026-01-01';
const flags = ['new_module_registry', 'enable_request_signal'];
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n', {flag:'wx'});
const quote = JSON.stringify;

export function validateOrders(path, info) {
  assert.equal(info.mode, 'consumer');
  assert.equal(info.main, 'Warehouse.Orders.Worker');
  assert.equal(info.entry, 'index.js');
  assert.equal(info.compatibilityDate, date);
  assert.deepEqual(info.compatibilityFlags, flags);
  assert.ok(info.assemblies.some(n => n.startsWith('SharedApi.')));
  assert.ok(!info.assemblies.some(n => /^Microsoft\.AspNetCore\.Server\.Kestrel\./i.test(n)));
  const names = info.files.map(f => f.name);
  assert.equal(names[0], info.entry);
  assert.ok(names.includes('mono.wasm'));
  assert.ok(names.includes('dispatch.mjs'));
  assert.deepEqual(readdirSync(path).sort(), [...names].sort());
  for (const {name, bytes, sha256:hash} of info.files) {
    assert.match(name, /^(?:[\w.-]+\.m?js|mono\.wasm)$/);
    const file = join(path, name);
    assert.ok(lstatSync(file).isFile());
    const data = readFileSync(file);
    assert.equal(data.length, bytes);
    assert.equal(sha256(data), hash);
  }
}

// Construct the config from an allowlist. No build hooks or routing metadata
// from the consumer or local checkout can be inherited.
export function config(role, suffix) {
  assert.ok(['lab', 'orders', 'inventory'].includes(role));
  assert.match(suffix, /^[0-9a-f]{12}$/);
  const order = role === 'orders';
  return {
    name: 'edgebridge-' + role + '-' + suffix,
    main: 'server/index.js', base_dir: 'server',
    compatibility_date: date, compatibility_flags: order ? flags : [],
    workers_dev: false, preview_urls: false, no_bundle: true, find_additional_modules: true,
    rules: [
      {type:'ESModule', globs:order ? ['*.js', '*.mjs'] : ['*.js'], fallthrough:false},
      ...(role === 'inventory' ? [] : [{type:'CompiledWasm', globs:['mono.wasm'], fallthrough:false}])
    ],
    ...(order ? {services:[{binding:'ORIGIN', service:'edgebridge-inventory-' + suffix}]} : {})
  };
}

function stage(out, sdk) {
  const local = join(root, 'dist');
  const lab = read(join(local, 'local.json'));
  assert.equal(lab.compatibilityDate, date);
  assert.deepEqual(lab.compatibilityFlags, []);
  verifyFiles(join(local, 'server'), lab.files);
  verifyPair(lab.replay, lab.assemblyId, true);
  const suffix = randomBytes(6).toString('hex');
  const services = [], bindings = [], entries = [];
  function add(role, source, names) {
    const dir = join(out, role);
    const server = join(dir, 'server');
    mkdirSync(server, {recursive:true});
    const cfg = config(role, suffix);
    write(join(dir, 'wrangler.json'), cfg);
    for (const name of names)
      copyFileSync(role === 'inventory' ? source : join(source, name), join(server, name));
    const modules = names.map(name => {
      const kind = name === 'mono.wasm' ? 'wasm' : 'esModule';
      return '(name=' + quote(name) + ',' + kind + '=embed ' + quote(role + '/server/' + name) + ')';
    });
    const connected = (cfg.services ?? []).map(b =>
      '(name=' + quote(b.binding) + ',service=' + quote(b.service) + ')');
    services.push(`(name=${quote(cfg.name)},worker=(compatibilityDate=${quote(cfg.compatibility_date)},
      compatibilityFlags=${quote(cfg.compatibility_flags)},modules=[${modules}],bindings=[${connected}]))`);
    if (role !== 'inventory')
      bindings.push('(name=' + quote(role.toUpperCase()) + ',service=' + quote(cfg.name) + ')');
    entries.push({role, cfg, server, names});
    return server;
  }
  const labFiles = ['index.js', ...lab.files.map(f => f.name).filter(n => n !== 'index.js')];
  verifyFiles(add('lab', join(local, 'server'), labFiles), lab.files);
  const evidence = {environment:'local-workerd', deployed:false, compatibilityDate:date,
    lab:{flags:[], manifestSha256:lab.manifestSha256, modules:labFiles.length}};
  assert.match(lab.manifestSha256, /^[0-9a-f]{64}$/);
  if (sdk) {
    const info = read(join(sdk, 'manifest.json'));
    const source = join(sdk, 'server');
    validateOrders(source, info);
    const inventory = add('inventory', join(root, 'inventory.mjs'), ['index.js']);
    const orders = add('orders', source, info.files.map(f => f.name));
    validateOrders(orders, info);
    evidence.orders = {flags, manifestSha256:sha256(readFileSync(join(sdk, 'manifest.json'))),
      modules:info.files.length, inventorySha256:sha256(readFileSync(join(inventory,'index.js')))};
  }
  copyFileSync(join(root, 'capture.mjs'), join(out, 'capture.mjs'));
  // Exercise the same helper and binding names an authenticated caller will use.
  const runner = `import {capturePair, checkOrders} from './capture.mjs';
    export default { async test(_, env) {
      const pair = await capturePair(env, ${quote(lab.assemblyId)});
      const orders = env.ORDERS ? await checkOrders(env) : null;
      console.log('STAGED_PAIR', JSON.stringify({pair, orders}));
    }};`;
  services.push(`(name="runner",worker=(compatibilityDate="${date}",bindings=[${bindings}],
    modules=[(name="runner.js",esModule=${quote(runner)}),(name="capture.mjs",esModule=embed "capture.mjs")]))`);
  writeFileSync(join(out,'local.capnp'),
    `using W = import "/workerd/workerd.capnp"; const config :W.Config = (services=[${services}]);`);
  const binary = process.env.WORKERD ?? 'workerd';
  const options = {cwd:out, env:{PATH:process.env.PATH, PWD:out}, encoding:'utf8', timeout:60000};
  const version = execFileSync(binary, ['--version'], options).trim().split('\n');
  assert.equal(version[0], 'workerd 2026-12-17');
  evidence.workerd = version[0];
  const log = execFileSync(binary, ['test','local.capnp'], options);
  const matches = [...log.matchAll(/^STAGED_PAIR (.+)$/gm)];
  assert.equal(matches.length, 1);
  const report = JSON.parse(matches[0][1]);
  evidence.lab.pair = verifyPair(report.pair, lab.assemblyId, true);
  assert.deepEqual(report.orders, sdk ? [405,201,409,502,201] : null);
  if (sdk) evidence.orders.statuses = report.orders;
  if (process.env.WRANGLER) evidence.wrangler = dryRun(process.env.WRANGLER, entries);
  write(join(out, 'local-evidence.json'), evidence);
  console.log('PASS staged private configs and local service bindings. No deployment.');
}

if (import.meta.main) {
  const [target, sdk, ...extra] = process.argv.slice(2);
  if (!target || extra.length) throw Error('Usage: node stage.mjs NEW_DIRECTORY [orders-bundle]');
  const out = resolve(target);
  mkdirSync(out, {mode:0o700}); // Refuse to replace an existing directory.
  try { stage(out, sdk); }
  catch (error) { rmSync(out, {recursive:true, force:true}); throw error; }
}
