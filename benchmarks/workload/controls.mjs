import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { buildBundle } from '../../src/EdgeBridge.Sdk/pack.mjs';

const [framework, sdk] = process.argv.slice(2);
const { compatibilityDate, compatibilityFlags } = JSON.parse(readFileSync('aspnet/manifest.json'));
const mono = buildBundle(name => readFileSync(join(framework, name)), sdk, 'mono');

// Substitute the HTTP entry for the loader test before emitting any modules.
// Recompute the manifest over the bytes actually served by each control.
function emit(mode, { modules, manifest }) {
  modules.set('index.js', readFileSync(join(import.meta.dirname, mode + '.mjs')));
  const server = join(mode, 'server');
  mkdirSync(server, {recursive: true});
  const files = Array.from(modules, ([name, data]) => {
    writeFileSync(join(server, name), data);
    return {
      name, bytes: data.length, gzip: gzipSync(data).length,
      sha256: createHash('sha256').update(data).digest('hex')
    };
  });
  const result = {
    ...manifest, mode, entry: 'index.js', compatibilityDate, compatibilityFlags,
    raw: files.reduce((total, f) => total + f.bytes, 0),
    gzipSum: files.reduce((total, f) => total + f.gzip, 0), files
  };
  writeFileSync(join(mode, 'manifest.json'), JSON.stringify(result, null, 2) + '\n');
}

emit('js', {modules: new Map(), manifest: {assemblies: []}});
emit('mono', mono);
