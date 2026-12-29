import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { verifyPair } from './capture.mjs';
export { challenges, verifyPair } from './capture.mjs';
export const modules = ['assemblies.js', 'index.js', 'loader.js', 'mono.wasm', 'native.js', 'page.js', 'runtime.js'];
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function check(ok, message) {
  if (!ok) throw new Error(message);
}

export function verifyFiles(path, files, wranglerOutput = false) {
  const names = readdirSync(path).filter(name => !(wranglerOutput && name === 'README.md'));
  check(JSON.stringify(names.sort()) === JSON.stringify(modules), 'Expected exactly the seven integrated modules');
  check(JSON.stringify(files.map(file => file.name).sort()) === JSON.stringify(modules), 'Manifest module mismatch');
  for (const { name, bytes, sha256: expected } of files) {
    const file = join(path, name);
    check(lstatSync(file).isFile(), 'Expected a regular module file');
    const data = readFileSync(file);
    check(data.length === bytes && sha256(data) === expected, 'Module hash or size mismatch for ' + name);
  }
}

if (import.meta.main) {
  const dist = join(import.meta.dirname, 'dist');
  if (process.argv.length !== 3) throw new Error('Usage: node verify.mjs <pair.json>');
  const baseline = JSON.parse(readFileSync(join(dist, 'local.json'), 'utf8'));
  verifyFiles(join(dist, 'server'), baseline.files);
  verifyPair(baseline.replay, baseline.assemblyId, true);
  let captured;
  try {
    captured = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  } catch {
    throw new Error('Unable to read capture. Supply a local JSON file containing two status/body objects.');
  }
  const pair = verifyPair(captured, baseline.assemblyId);
  console.log(JSON.stringify({ result: 'Capture matches local replay', manifestSha256: baseline.manifestSha256, pair }, null, 2));
}
