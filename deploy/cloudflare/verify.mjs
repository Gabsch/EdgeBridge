import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const challenges = ['Edge37', 'Worker92'];
export const modules = ['assemblies.js', 'index.js', 'loader.js', 'mono.wasm', 'native.js', 'page.js', 'runtime.js'];
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const positive = value => Number.isSafeInteger(value) && value > 0;
const validId = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) &&
  id !== '00000000-0000-0000-0000-000000000000';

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

// Return only known synthetic fields. Do not copy URLs, credentials or other capture metadata.
export function verifyPair(pair, expectedId, singleIsolate = false) {
  check(validId(expectedId), 'Missing or invalid local assembly ID');
  check(Array.isArray(pair) && pair.length === 2, 'Expected exactly two captures');
  const results = challenges.map((input, i) => {
    const { status, body } = pair[i] ?? {};
    const route = body?.route;
    const output = [...input].reverse().join('').toUpperCase();
    const asyncOutput = '7' + output;
    check(status === 200 && route?.status === 200, 'Expected HTTP and ASP.NET status 200 for ' + input);
    check(body.assemblyId === expectedId, 'Assembly ID differs from the local replay');
    check(body.framework === '.NET 10.0.16' && body.rid === 'browser-wasm' && body.architecture === 'Wasm', 'Runtime mismatch');
    check(body.input === input && route.input === input, 'Wrong challenge or capture order');
    check(body.output === output && body.asyncOutput === asyncOutput && route.output === asyncOutput, 'Incorrect managed output');
    check(positive(body.seq) && positive(route.scope) && route.disposals === 1, 'Invalid sequence, scope or disposal count');
    return { status, body: {
      framework: body.framework, rid: body.rid, architecture: body.architecture, assemblyId: expectedId,
      input, seq: body.seq, output, asyncOutput,
      route: { input, output: asyncOutput, status: route.status, scope: route.scope, disposals: route.disposals }
    }};
  });
  // workerd's one local isolate shares counters. Two remote requests may land in different isolates.
  if (singleIsolate) {
    check(results[0].body.route.scope !== results[1].body.route.scope, 'Repeated local scope');
    check(results[0].body.seq !== results[1].body.seq, 'Repeated local sequence');
  }
  return results;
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
