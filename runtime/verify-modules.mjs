import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const root = process.argv[2] ?? 'dist/server';
const m = JSON.parse(readFileSync(process.argv[3] ?? 'manifest.json','utf8'));
assert.deepEqual(readdirSync(root).sort(),m.files.map(f=>f.name).sort());
for(const f of m.files){
  const bytes=readFileSync(join(root,f.name));
  assert.equal(bytes.length,f.bytes,f.name);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),f.sha256,f.name);
}
assert.equal(m.assemblies.some(n=>/kestrel/i.test(n)),false);
console.log('Verified '+m.files.length+' module hashes. '+m.assemblies.length+' managed assemblies. No Kestrel assembly in the manifest.');
