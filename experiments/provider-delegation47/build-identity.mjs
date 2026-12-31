import {readFileSync as file} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const drivers={
 'bursts/check.mjs':['reader',t=>t.runs[0].waves[0].rows[0].record[0][1]],
 'rpc/verify.mjs':['reader',t=>t.runs[0].rows[0].record[0][1]],
 'rpc/summary.mjs':['reader',t=>t.runs[0].rows[0].record[0][1]],
 'rotation/verify.mjs':['reader',t=>t.runs[0].rows[1].data.text],
 'wake/verify.mjs':['alarm',t=>t.trials[0].inspect.job.history[0].assembly],
 'races/verify.mjs':['reconcile',t=>t.runs[0].results[0].history[0].calls[0].assembly],
 'admission/check.mjs':['relay',t=>t.runs[0].replies[0].assembly]
};
const run=Object.keys(drivers).find(k=>process.argv[1]&&resolve(process.argv[1])===fileURLToPath(new URL(k,import.meta.url)));
const summary=name=>JSON.parse(file(new URL('./builds/'+name+'.json',import.meta.url)));

// A path to a separate, local rebuild is opt-in. The archived and hosted
// checks always retain their own recorded digests and assembly identifiers.
function inspectRebuild(){
 if(process.argv[3]!=='--built')return;
 assert(run&&process.argv.length===5,'use a supported local checker with TRACE --built BUILD');
 const [name,first]=drivers[run],ref=summary(name);
 const trace=JSON.parse(file(process.argv[2]));
 const folder=resolve(process.argv[4],'bundle');
 const build=JSON.parse(file(join(folder,'manifest.json')));
 for(const k of ['version','packageVersion','main','compatibilityDate','compatibilityFlags'])assert.deepEqual(build[k],ref[k]);
 assert.equal(build.files.length,ref.files.length);
 const digests={};
 for(const f of build.files){
  assert.match(f.name,/^[a-zA-Z0-9._-]+$/);
  assert(!Object.hasOwn(digests,f.name));
  const bytes=file(join(folder,'server',f.name));
  assert.equal(bytes.length,f.bytes);
  const digest=createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest,f.sha256);
  digests[f.name]=digest;
 }
 assert.deepEqual(trace.digests,digests);
 const assembly=first(trace).split(' ')[0];
 assert.match(assembly,/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/);
 console.error('Checking a local rebuild only. First observed assembly',assembly);
 return {name,assembly,build,digests};
}
const local=inspectRebuild();
export const recorded=(name,id)=>local?.name===name?local.assembly:id;
export const modules=name=>local?.name===name?local.build:summary(name);
export function verifyDigests(name,digests){
 assert.deepEqual(digests,Object.fromEntries(modules(name).files.map(f=>[f.name,f.sha256])));
}
