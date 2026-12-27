import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { challenges, sha256, verifyFiles, verifyPair } from './verify.mjs';

const root = import.meta.dirname;
const args = process.argv.slice(2);
const dryRun = args.includes('--wrangler');
const dirs = args.filter(x => x !== '--wrangler');
if (dirs.length > 1 || dirs[0]?.startsWith('-')) throw new Error('Usage: node preflight.mjs [runtime-dir] [--wrangler]');
const runtime = dirs.length ? resolve(dirs[0]) : resolve(root, '../../runtime');
const source = join(runtime, 'dist/server');
const dist = join(root, 'dist');
const server = join(dist, 'server');
const manifest = readFileSync(join(runtime, 'manifest.json'));
const { files, assemblies } = JSON.parse(manifest);
if (!assemblies.some(a => a.startsWith('Microsoft.AspNetCore.Hosting.Server.Abstractions.')) ||
    assemblies.some(a => /kestrel/i.test(a))) throw new Error('Build the integrated probe with runtime/run.sh first');
verifyFiles(source, files);
const config = JSON.parse(readFileSync(join(root, 'wrangler.json')));
if (config.workers_dev !== false || config.preview_urls !== false || !config.no_bundle ||
    !config.find_additional_modules || config.compatibility_flags.length || config.main !== 'dist/server/index.js' ||
    config.base_dir !== 'dist/server' || config.route || config.routes || config.build) {
  throw new Error('Use the unmodified local-only preflight configuration');
}

mkdirSync(dist, { recursive: true });
rmSync(join(dist, 'local.json'), { force: true });
rmSync(server, { recursive: true, force: true });
cpSync(source, server, { recursive: true });
verifyFiles(server, files);

// Read the MVID from a fresh local execution of the bytes about to go into Wrangler.
const runner = `export default {
  async test(controller,env) {
    const results = [];
    for (const input of ${JSON.stringify(challenges)}) {
      const r = await env.LAB.fetch('https://probe.invalid/verify?q=' + input);
      results.push({status:r.status,body:await r.json()});
    }
    console.log("LOCAL_PAIR", JSON.stringify(results));
  }
};`;
const workerModules = ['index.js', ...files.map(f=>f.name).filter(n => n !== 'index.js')]
  .map(name => `(name = "${name}", ${name.endsWith('.wasm') ? 'wasm' : 'esModule'} = embed "server/${name}")`);
const date = config.compatibility_date;
const capnp = `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [
  (name = "lab", worker = (compatibilityDate = "${date}", modules = [${workerModules.join(',')} ])),
  (name = "runner", worker = (compatibilityDate = "${date}",
    modules = [(name = "test.js", esModule = embed "replay.js")],
    bindings = [(name = "LAB", service = "lab")]))
]);`;
writeFileSync(join(dist, 'replay.js'), runner);
writeFileSync(join(dist, 'local.capnp'), capnp);
const workerd = process.env.WORKERD || 'workerd';
const log = execFileSync(workerd, ['test', 'local.capnp'], { cwd:dist, env:{ PATH:process.env.PATH, PWD:dist }, encoding:'utf8', timeout:30000 });
const match = log.match(/LOCAL_PAIR (\[.*\])/);
if (!match) throw new Error('No local challenge pair. Check workerd version and console output.');
const raw = JSON.parse(match[1]);
const assemblyId = raw[0]?.body?.assemblyId;
const replay = verifyPair(raw, assemblyId, true);
const baseline = { assemblyId, manifestSha256: sha256(manifest), files, replay, compatibilityDate: date, compatibilityFlags: [] };

if (dryRun) {
  const home = join(dist, 'wrangler-home');
  const out = join(dist, 'dry-run');
  mkdirSync(home, { recursive:true });
  rmSync(out, { recursive:true, force:true });
  const wrangler = process.env.WRANGLER || join(root, '.scratch/node_modules/.bin/wrangler');
  // No inherited account tokens, personal CLI state or shell command interpolation.
  const env = { PATH: process.env.PATH, HOME: home, CI: 'true', WRANGLER_SEND_METRICS: 'false' };
  const options = { cwd: root, env, encoding:'utf8', timeout:60000 };
  const version = execFileSync(wrangler, ['--version'], options).trim();
  if (version !== '4.177.0') throw new Error('Expected Wrangler 4.177.0');
  execFileSync(wrangler, ['deploy','--dry-run','--config','wrangler.json','--outdir',out], { ...options, stdio:'inherit' });
  verifyFiles(out, files, true);
  baseline.wranglerDryRun = version;
  console.log('Wrangler dry run preserved all seven module hashes.');
}
verifyFiles(server, files);
writeFileSync(join(dist, 'pair.json'), JSON.stringify(replay, null, 2) + '\n');
writeFileSync(join(dist, 'local.json'), JSON.stringify(baseline, null, 2) + '\n');
console.log('Local replay passed for ' + challenges.join(' and ') + '. Assembly ID ' + assemblyId + '. No deployment.');
