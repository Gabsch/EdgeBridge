// Package only the generated configs and verified module bytes in isolation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { sha256 } from './verify.mjs';

const version = '4.177.0';

export function verifyPackage({server, names, cfg}, output, log) {
  // Wrangler may add a README alongside its output.
  const produced = readdirSync(output).filter(name => name !== 'README.md');
  assert.deepEqual(produced.sort(), [...names].sort());
  const moduleHashes = {};
  for (const name of produced) {
    const file = join(output, name);
    assert.ok(lstatSync(file).isFile());
    const hash = sha256(readFileSync(file));
    assert.equal(hash, sha256(readFileSync(join(server, name))), name);
    moduleHashes[name] = hash;
  }
  assert.ok(log.includes('--dry-run: exiting now.'), 'Missing Wrangler dry-run confirmation');
  if (names.includes('mono.wasm'))
    assert.ok(/mono\.wasm\s*│\s*compiled-wasm/.test(log), 'Missing compiled Mono module');
  if (cfg.services)
    assert.ok(log.includes('env.ORIGIN (' + cfg.services[0].service + ')'), 'Unexpected inventory binding');
  else assert.ok(log.includes('No bindings found.'), 'Unexpected service binding');
  const match = /Total Upload: (\d+\.\d+) KiB \/ gzip: (\d+\.\d+) KiB/.exec(log);
  assert.ok(match, 'Missing Wrangler package sizes');
  // Never include generated Worker names, local paths or raw logs in public evidence.
  return {uploadKiB:Number(match[1]), gzipKiB:Number(match[2]), moduleHashes};
}

export function dryRun(binary, entries) {
  assert.ok(isAbsolute(binary), 'Set WRANGLER to the absolute path of the pinned CLI');
  const temp = mkdtempSync(join(tmpdir(), 'edgebridge-wrangler-'));
  try {
    const home = join(temp, 'home');
    mkdirSync(home);
    const options = {cwd:temp, encoding:'utf8', timeout:60000,
      env:{PATH:process.env.PATH, HOME:home, CI:'true', WRANGLER_SEND_METRICS:'false'}};
    assert.equal(execFileSync(binary, ['--version'], options).trim(), version);
    const result = {version, dryRun:true};
    for (const entry of entries) {
      const {role, cfg, server, names} = entry;
      const cwd = join(temp, role);
      const output = join(cwd, 'output');
      mkdirSync(join(cwd, 'server'), {recursive:true});
      writeFileSync(join(cwd, 'wrangler.json'), JSON.stringify(cfg));
      for (const name of names) copyFileSync(join(server, name), join(cwd, 'server', name));
      const log = execFileSync(binary, ['deploy','--dry-run','--config','wrangler.json','--outdir',output],
        {...options, cwd});
      result[role] = verifyPackage(entry, output, log);
      console.log('PASS Wrangler dry run', role, names.length, 'unchanged modules');
    }
    return result;
  } finally { rmSync(temp, {recursive:true, force:true}); }
}
