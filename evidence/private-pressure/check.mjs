import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {stats,verify} from '../../experiments/private-pressure/check.mjs';
import {verifyTrace} from '../../experiments/private-pressure/trace.mjs';
import {checkSplit} from '../../experiments/private-pressure/check-split.mjs';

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
  keys(row,'outcome wave warm ms intact statuses isolate first ready siblingMs budget dispatch waveMs isolates'+
    (Object.hasOwn(row,'compat')?' compat':''));
  keys(row.budget,'active live abandoned peak rejected limit reserve body scratch snapshot transfer bodyPeak scratchPeak snapshotPeak transferPeak started completed disposed duplicates during canceled partial delays expired denied assembly');
  keys(row.dispatch,'starts finishes peak cancels timeouts retires sends before during selected pending');
  verify(row);
  assert.equal(row.budget.assembly,assembly);
  assert(!waves.has(row.wave) && !isolates.has(row.isolate));
  waves.add(row.wave);
  isolates.add(row.isolate);
}
local.forEach(checkRun);
console.log('Private pressure controls verified for '+assembly);

// A derived stage retains the original consumer revision. Pin its entrypoint
// and every additional adapter independently of the managed build identity.
const digest=data=>createHash('sha256').update(data).digest('hex');
const single=json('single-build.json');
assert.deepEqual(single,{...build,modules:{dependency,
  app:{...app,'wave.mjs':caller['wave.mjs'],'check.mjs':caller['check.mjs'],'single.mjs':hash('single.mjs')},
  caller:{'index.mjs':caller['index.mjs'],'wave.mjs':hash('single-call.mjs')}}});
const paced=json('paced-build.json');
const entry=read('../../experiments/private-pressure/caller.mjs').toString('utf8');
assert.deepEqual(paced,{...build,modules:{dependency,app,caller:{...caller,
  'index.mjs':digest(entry.replace('./wave.mjs','./paced.mjs')),'paced.mjs':hash('paced.mjs')}}});
for (const mode of ['single','paced']) {
  const runs=json(mode+'-local.json');
  assert.deepEqual(runs.map(r=>r.compat),[false,true]);
  runs.forEach(checkRun);
}

// Pin the observer and generated entry in addition to the unmodified wave.
function checkTraced({trace,...row},mode) {
  checkRun(row);
  keys(trace,'mode rows');
  for(const entry of trace.rows) keys(entry,'id context marker status bytes end sends abort wrong');
  verifyTrace(trace,mode);
}
for (const mode of ['inline','loopback']) {
  const script="export {Probe} from './contexts.mjs';\nimport {measure} from './contexts.mjs';\n"+
    "export default {fetch(r,env,ctx){return measure(r,env,ctx,'"+mode+"');}};\n";
  const adapter={...single.modules.app,'single.mjs':digest(script),
    'trace.mjs':hash('trace.mjs'),'contexts.mjs':hash('contexts.mjs')};
  assert.deepEqual(json(mode+'-build.json'),{...single,modules:{...single.modules,app:adapter}});
  const runs=json(mode+'-local.json');
  assert.deepEqual(runs.map(r=>r.compat),[false,true]);
  for (const row of runs) {
    checkTraced(row,mode);
    const stats=row.trace.rows.find(r=>r.id===34);
    assert.deepEqual([row.dispatch.peak,row.budget.peak,stats.bytes],[20,15729492,165]);
  }
}
console.log('Verified shared and loopback context controls on both local runtimes.');

const split=json('split.json');
assert.deepEqual(split.map(r=>[r.compat,r.route]),
  [[false,'owner'],[false,'other'],[true,'owner'],[true,'other']]);
for(const {compat,...result} of split) checkSplit(result,result.route,assembly);

function keys(value,fields) {
  assert.deepEqual(Object.keys(value).sort(),fields.split(' ').sort());
}
function deployment(file,manifest) {
  const trial=json(file);
  keys(trial,'observedAtUTC provider entry source buildSha256 bindings deployments observed events cleanupVerified');
  assert.match(trial.observedAtUTC,/^\d{4}-\d{2}-\d{2}T[\d:.]+\+00:00$/);
  for(const key of ['wave','isolate']) assert.match(trial.observed[key],/^[a-f0-9-]{36}$/);
  for(const group of [trial.deployments,trial.events]) keys(group,'caller app dependency');
  assert.equal(trial.provider,'Cloudflare Workers');
  assert.equal(trial.entry,'scheduled');
  assert.equal(trial.cleanupVerified,true);
  assert.equal(trial.source,build.revision);
  assert.equal(trial.buildSha256,digest(read(manifest)));
  assert.deepEqual(trial.bindings,{APP:'app',HTTP_ORIGIN:'dependency'});
  for(const role of ['caller','app','dependency']) {
    const id=trial.deployments[role];
    keys(id,'deploymentDigest versionDigest urlsDisabled');
    assert.equal(id.urlsDisabled,true);
    for(const value of [id.deploymentDigest,id.versionDigest]) assert.match(value,/^[0-9a-f]{64}$/);
    for(const event of trial.events[role]) {
      keys(event,'operation status outcome exceptions cpuMs wallMs');
      assert.match(event.operation,/^(scheduled|single|ready|release|stats|(?:work|ok|headers|body|fault)\/\d{1,2})$/);
      assert.ok(event.status===null || Number.isInteger(event.status));
      assert.ok(Number.isInteger(event.exceptions) && event.exceptions>=0);
      assert.match(event.outcome,/^[a-zA-Z]{1,28}$/);
      for(const ms of [event.cpuMs,event.wallMs]) assert.ok(ms===null || (Number.isFinite(ms) && ms>=0));
    }
  }
  assert.deepEqual(trial.events.caller.map(e=>[e.operation,e.outcome,e.exceptions]),[['scheduled','ok',0]]);
  return trial;
}
const direct=deployment('direct.json','build.json');
const d=direct.observed;
assert.deepEqual([d.outcome,d.phase,d.reason,d.isolates],['INCONCLUSIVE','hold','split',2]);
assert.deepEqual(d.statuses,[]);
keys(d,'wave warm ms intact statuses isolate first isolates phase reason outcome');
assert.equal(d.intact,0);
assert.deepEqual(d.ms,[794,19,18,17,14,16,14,17,19]);
assert.deepEqual(d.ms,[d.first,...d.warm]);
function exact(events,op,status) {
  assert.deepEqual(events.filter(e=>e.operation===op).map(e=>[e.status,e.outcome,e.exceptions]),
    [[status,'ok',0]],op);
}
for (let slot=0;slot<=8;slot++) {
  exact(direct.events.app,'work/'+slot,200);
  exact(direct.events.dependency,'ok/'+slot,200);
}
for (const slot of [9,12]) exact(direct.events.app,'work/'+slot,421);
assert.equal(direct.events.app.length,13);
assert.equal(direct.events.dependency.length,9);
assert.deepEqual(direct.events.app.filter(e=>e.exceptions).map(e=>[e.operation,e.outcome,e.exceptions,e.wallMs]).sort(),
  [['work/11','exception',1,7033],['work/15','exception',1,7029]]);
console.log('Original split preserved. Both derived builds, local controls and synthetic release paths verified.');

const one=deployment('single.json','single-build.json');
checkRun(one.observed);
assert.equal(one.events.app.length,1);
exact(one.events.app,'single',200);
assert.deepEqual([one.events.app[0].cpuMs,one.events.app[0].wallMs,one.events.caller[0].wallMs],[883,1053,1145]);
assert.equal(one.observed.waveMs,282);
assert.equal(one.observed.dispatch.sends,15);
assert.equal(one.events.dependency.length,11);
for (const slot of [0,1,2,3,4,5,6,7,8,25]) exact(one.events.dependency,'ok/'+slot,200);
exact(one.events.dependency,'fault/28',503);
console.log('Single inbound invocation verified. Dependency events cover 11 of the 15 observed sends.');

const independent=deployment('paced.json','paced-build.json');
const p=independent.observed;
keys(p,'wave warm ms intact statuses isolate first isolates phase reason outcome');
assert.deepEqual([p.outcome,p.phase,p.reason,p.isolates,p.intact],['INCONCLUSIVE','hold','split',2,0]);
assert.deepEqual(p.statuses,[]);
assert.deepEqual(p.ms,[2036,36,29,28,28,31,26,27,27]);
assert.deepEqual(p.ms,[p.first,...p.warm]);
assert.equal(independent.events.app.length,11);
assert.equal(independent.events.dependency.length,9);
for (let slot=0;slot<=8;slot++) {
  exact(independent.events.app,'work/'+slot,200);
  exact(independent.events.dependency,'ok/'+slot,200);
}
exact(independent.events.app,'work/10',421);
exact(independent.events.app,'release',421);
assert.equal(new Set([p.wave,d.wave,one.observed.wave]).size,3);
assert.equal(new Set([p.isolate,d.isolate,one.observed.isolate]).size,3);
console.log('Paced split verified. Release returned 421. No final event for slot 9.');

// One outer entry, with each operation going through a named loopback binding.
// The synthetic trace is complete. Real-time provider events cover a subset.
const nested=deployment('loopback.json','loopback-build.json');
const n=nested.observed;
checkTraced(n,'loopback');
assert.equal(new Set([p.wave,d.wave,one.observed.wave,n.wave]).size,4);
assert.equal(new Set([p.isolate,d.isolate,one.observed.isolate,n.isolate]).size,4);
const byId=new Map(n.trace.rows.map(r=>[r.id,r]));
const statsText=Object.values(n.budget).join(' ');
assert.deepEqual(stats(statsText),n.budget);
assert.equal(byId.get(34).bytes,Buffer.byteLength(statsText));
assert.deepEqual([n.dispatch.peak,n.budget.peak,n.waveMs,nested.events.caller[0].wallMs],
  [20,15729492,306,1580]);
assert.deepEqual(n.warm,[14,13,14,15,15,19,15,13]);
assert.deepEqual(n.ms,[52,...n.warm,...Array(15).fill(97),4,32,84,90,12,2,15,13]);
assert.equal(nested.events.app.length,11);
assert.equal(nested.events.dependency.length,11);
for (let slot=0;slot<=8;slot++) {
  exact(nested.events.app,'work/'+slot,byId.get(slot).status);
  exact(nested.events.dependency,'ok/'+slot,200);
}
exact(nested.events.app,'ready',byId.get(32).status);
exact(nested.events.app,'work/24',byId.get(24).status);
exact(nested.events.dependency,'ok/25',200);
exact(nested.events.dependency,'fault/28',503);
const firstEntry=nested.events.app.find(e=>e.operation==='work/0');
assert.deepEqual([firstEntry.cpuMs,firstEntry.wallMs],[978,1007]);
console.log('Hosted loopback verified. All 35 operations complete. Captured 11 app and 11 dependency events.');
