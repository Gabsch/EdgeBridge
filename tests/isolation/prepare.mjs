import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const [, , src, dest, kind] = process.argv;
const manifest = JSON.parse(readFileSync(join(src, 'manifest.json')));
assert.ok(manifest.assemblies.some(n => n.startsWith('Microsoft.AspNetCore.')),
  'Run the integrated build first. The Mono-only build has no ASP.NET request pipeline.');
const names = ['index.js', 'page.js', 'mono.wasm', 'loader.js', 'native.js', 'runtime.js', 'assemblies.js'];
for (const name of names) {
  const blob = readFileSync(join(src, 'dist/server', name));
  const entry = manifest.files.find(f => f.name === name);
  assert.equal(createHash('sha256').update(blob).digest('hex'), entry?.sha256, name);
  writeFileSync(join(dest, name), blob);
}
let js = readFileSync(join(dest, 'index.js'), 'utf8');
assert.equal(js, readFileSync(join(src, 'worker.mjs'), 'utf8'), 'Stale worker build');
function replaceOnce(anchor, replacement) {
  const parts = js.split(anchor);
  assert.equal(parts.length, 2, 'Adapter changed at ' + anchor);
  js = parts.join(replacement);
}
replaceOnce('async roundTrip(input){await scheduler.wait(1);return input+"7";}', 'roundTrip, disposed');
if (kind === 'baseline') replaceOnce('const [status,scope,disposals,body] = wire.split', `await readAfterDispatch(path.split('/').at(-1));
  const [status,scope,disposals,body] = wire.split`);
if (kind !== 'baseline') {
  replaceOnce('async function settle(runtime,pending)', 'async function settle(runtime,pending,owner)');
  replaceOnce('settle(runtime, Probe.Dispatch(method,path))', "settle(runtime, Probe.Dispatch(method,path), path.split('/').at(-1))");
  replaceOnce('if(!settled) runtime.Module._mono_background_exec();', `if (owner && queued.has(owner)) {
      const job = queued.get(owner);
      queued.delete(owner);
      readAfterDispatch(owner).then(job.resolve,job.reject);
    }
    // Reproduce a race observed without this guard. For the success pair
    // only, leave B's first managed resumption to A's active pump.
    if (!settled && !(owner === 'SuccessB' && !resumedBy)) {
      pumping = owner;
      try { runtime.Module._mono_background_exec(); }
      finally { pumping = null; }
    }`);
}
replaceOnce('try {return await run(request);}', `try {
      if (new URL(request.url).pathname === '/observations') {
        return Response.json({ disposed: events, pending: [...unread.keys(),...queued.keys()], canceled, faults, resumedBy });
      }
      return await run(request);
    }`);
writeFileSync(join(dest, 'index.js'), js + '\nconst useQueue = ' + (kind === 'managed') + ';\n' + readFileSync('instrument.mjs', 'utf8'));
for (const name of ['runner.mjs', 'origin.mjs']) copyFileSync(name, join(dest, name));
const modules = names.map(name => `(name = "${name}", ${name.endsWith('.wasm') ? 'wasm' : 'esModule'} = embed "${name}")`);
for (const mode of ['default', 'compat']) {
  const flag = mode === 'compat' ? 'compatibilityFlags = ["nodejs_compat"],' : '';
  writeFileSync(join(dest, mode + '.capnp'), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
   (name = "lab", worker = (compatibilityDate = "2026-01-01", ${flag}
     modules = [${modules.join(',\n       ')}],
     bindings = [(name = "ORIGIN", service = "origin")])),
   (name = "origin", worker = (compatibilityDate = "2026-01-01",
     modules = [(name = "origin.mjs", esModule = embed "origin.mjs")])),
   (name = "runner", worker = (compatibilityDate = "2026-01-01",
     modules = [(name = "runner.mjs", esModule = embed "runner.mjs")],
     bindings = [(name = "KIND", text = "${kind}"), (name = "LAB", service = "lab"), (name = "ORIGIN", service = "origin")]))
  ]
);
`);
}
