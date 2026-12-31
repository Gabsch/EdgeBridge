import {execFileSync} from 'node:child_process';
import {readFileSync as file,readdirSync as ls} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const digest=p=>createHash('sha256').update(file(p)).digest('hex');
const pin={
  "reader": "9ff366bc11bf572ae08c3590f2a1acaec4197e1576e48dc8b96fd1898fca6b6f",
  "alarm": "d622203b13ee75cf6e0bf432db51a5631a1a287eaa275e4955118ea7b3728482",
  "relay": "bac215ea3cd07cd8aeaa806e2911052208a59f16805447db820bddc67de0a136",
  "reconcile": "e4576bd5d358451ffeadafc168b52218740a271bc097dbef8e61d4651cb52308"
};
const local=process.argv.includes('--local-only');
for(const [name,sha] of Object.entries(pin)){
 const path='builds/'+name+'.json';
 assert.equal(digest(path),sha);
 const m=JSON.parse(file(path));
 assert.equal(m.version,'SDK 10.0.405 / Mono 10.0.16');
 assert.equal(m.packageVersion,'0.4.0-alpha.2');
 assert.equal(m.compatibilityDate,'2026-01-01');
 assert.deepEqual(m.compatibilityFlags,['new_module_registry','enable_request_signal']);
 assert.equal(m.files.length,['reader','relay'].includes(name)?15:13);
 assert.equal(new Set(m.files.map(f=>f.name)).size,m.files.length);
 for(const f of m.files){
   assert.match(f.name,/^[a-zA-Z0-9._-]+$/);
   assert.match(f.sha256,/^[a-f0-9]{64}$/);
   assert(Number.isSafeInteger(f.bytes)&&f.bytes>0);
 }
 const trials={reader:['bursts/local','rpc/results','rotation/results'],alarm:['recovery/results','wake/results'],relay:['relay/results','admission/results'],reconcile:['reconcile/results','races/results']};
 for(const t of trials[name])assert.deepEqual(JSON.parse(file(t+'.json')).digests,Object.fromEntries(m.files.map(f=>[f.name,f.sha256])),t+' module digests');
 console.log(m.main,m.files.length,'module digests,',m.files.reduce((a,f)=>a+f.bytes,0),'bytes');
}
const node=(...args)=>execFileSync(process.execPath,args,{encoding:'utf8',maxBuffer:4<<20,stdio:['ignore','pipe','inherit']});
const checks=['bursts/check.mjs','wake/verify.mjs','expiry/check.mjs','recovery/verify.mjs','reconcile/verify.mjs','races/verify.mjs','rotation/verify.mjs','rpc/verify.mjs','relay/check.mjs','relay/check.mjs relay/repeat.json','admission/check.mjs'];
assert.equal(digest('admission/results.json'),digest('admission/repeat.json'));
for(const d of ['recovery','reconcile','races','admission']){
 const a=JSON.parse(file(d+'/results.json')),b=JSON.parse(file(d+'/repeat.json'));
 assert.deepEqual(a.digests,b.digests,d+' repeat build');
 checks.push(d+'/'+(d==='admission'?'check':'verify')+'.mjs '+d+'/repeat.json');
}
if(!local)checks.push('hosted/check.mjs');
for(const c of checks){node(...c.split(' '));console.log('Verified',c);}
const tests=[...new Set(checks.map(s=>s.split('/')[0]))].flatMap(d=>ls(d).filter(p=>p.endsWith('.test.mjs')).map(p=>d+'/'+p));
assert.equal(tests.length,local?10:11);
let output;
try{ output=node('--test','--test-reporter=tap',...tests) }
catch(e){console.error(e.stdout?.split('\n').filter(l=>!/^ok |^# Subtest|^  ---|^  \.\.\.|^  duration|^  type:/.test(l)).join('\n'));process.exit(1)}
assert.match(output,/^# fail 0$/m);
assert.match(output,/^# skipped 0$/m);
assert.match(output,/^# cancelled 0$/m);
console.log(output.split('\n').filter(l=>l.startsWith('# ')&&!l.startsWith('# Subtest:')).slice(-8).join('\n'));
