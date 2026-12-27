import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

// Run only from the copy in the temporary Worker build directory.
const dll = 'bin/Release/net10.0/SharedApi.dll';
const kestrel = readFileSync('../Kestrel/' + dll);
const worker = readFileSync(dll);
assert.ok(kestrel.equals(worker), 'Launchers were built from different SharedApi assemblies');
console.log('SharedApi.dll SHA-256 before trimming:', createHash('sha256').update(worker).digest('hex'));

const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
for (const name of ['SharedApi', 'EdgeBridge.AspNetCore', 'EdgeBridge.Sample.Worker']) {
  assert.ok(manifest.assemblies.some(path => path.startsWith(name + '.')), 'Missing ' + name);
}
assert.ok(!manifest.assemblies.some(path => /kestrel/i.test(path)), 'Worker retained Kestrel');
const modules = manifest.files.map(file => file.name);
const entries = modules.map(name => {
  const mode = name.endsWith('.wasm') ? 'wasm' : 'esModule';
  return `(name = "${name}", ${mode} = embed "dist/server/${name}")`;
});
for (const compat of [false, true]) {
  const flags = ['new_module_registry', 'enable_request_signal'];
  if (compat) flags.push('nodejs_compat');
  writeFileSync(compat ? 'parity-node.capnp' : 'parity.capnp', `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "sample", worker = (compatibilityDate = "2026-01-01", compatibilityFlags = ${JSON.stringify(flags)},
      modules = [${entries.join(',\n        ')}])),
    (name = "runner", worker = (compatibilityDate = "2026-01-01",
      modules = [
        (name = "worker-test.mjs", esModule = embed "worker-test.mjs"),
        (name = "collect.mjs", esModule = embed "collect.mjs"),
        (name = "corpus.json", json = embed "corpus.json")
      ],
      bindings = [(name = "LAB", service = "sample")]))
  ]
);
`);
}
