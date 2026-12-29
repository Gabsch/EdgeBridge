import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {verify} from '../../experiments/private-pressure/check.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url));
const json=file=>JSON.parse(read(file));
const hash=file=>createHash('sha256').update(read('../../experiments/private-pressure/'+file)).digest('hex');
const build=json('build.json');
const local=json('local.json');
const {dependency,app,caller}=build.modules;
assert.match(build.revision,/^[0-9a-f]{40}$/);
assert.equal(build.consumer,hash('Program.cs'));
assert.equal(build.date,'2026-01-01');
assert.deepEqual(build.flags,{dependency:['enable_request_signal'],
  app:['new_module_registry','enable_request_signal'],caller:['enable_request_signal']});
assert.deepEqual(dependency,{'index.mjs':hash('dependency.mjs')});
assert.deepEqual(caller,{'index.mjs':hash('caller.mjs'),'wave.mjs':hash('wave.mjs'),'check.mjs':hash('check.mjs')});
assert.equal(app['front.mjs'],hash('front.mjs'));
assert.equal(Object.keys(app).length,16);
for (const digest of Object.values(app)) assert.match(digest,/^[0-9a-f]{64}$/);
assert.deepEqual(local.map(r=>r.compat),[false,true]);
const assembly=local[0].budget.assembly;
const waves=new Set(),isolates=new Set();
function checkRun(row) {
  assert.equal(row.outcome,'PASS');
  verify(row);
  assert.equal(row.budget.assembly,assembly);
  assert(!waves.has(row.wave) && !isolates.has(row.isolate));
  waves.add(row.wave);
  isolates.add(row.isolate);
}
local.forEach(checkRun);
console.log('Private pressure controls verified for '+assembly);
