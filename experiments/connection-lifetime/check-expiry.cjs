// Offline verification of the committed synthetic expiry observations.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const [header,...cases]=readFileSync(__dirname+'/expiry.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l));
assert.deepEqual(header,{version:'SDK 10.0.405 / Mono 10.0.16',packageVersion:'0.4.0-alpha.2',
  compatibilityDate:'2026-01-01',compatibilityFlags:['new_module_registry','enable_request_signal'],
  chromium:'149.0.7827.0',node:'v24.24.0',playwright:'1.62.1',signalR:'10.0.11'});
const remaining=new Set();
for(const label of ['plain','node'])for(const profile of ['wrapped','first','stock-first'])
  for(const trial of ['idle','short','wake','overlap']) remaining.add([label,profile,trial].join('/'));
let requests=0,dispatches=0,checks=0;
for(const r of cases) {
  assert(remaining.delete(r.label+'/'+r.scenario));
  const [profile,trial]=r.scenario.split('/');
  const overlap=trial==='overlap', lease=trial==='wake'||trial==='short';
  const n=overlap?7:1, retained=profile==='wrapped';
  assert.equal(r.rounds,overlap?6:1);
  assert.equal(r.clone,'owner-missing');
  assert.equal(r.captured,'owner-retired');
  assert.equal(r.cancelObservedMs.length,r.rounds);
  assert(r.cancelObservedMs.every(t=>Number.isSafeInteger(t)&&t>=0&&t<1000));
  if(!overlap) {
    assert.equal(r.beforeIdle.disposed,0);
    assert.deepEqual(r.afterIdle,lease?r.afterLease:r.beforeIdle);
    assert.equal(r.afterIdle.disposed,Number(trial==='wake'));
    assert.equal(r.afterIdle.stops,Number(trial==='wake'&&!retained));
    if(lease) assert.equal(r.lease.status,trial==='wake'&&!retained?200:408);
  }
  assert.equal(r.memory.length,r.rounds+1);
  for(const [index,p] of [...r.memory,r.afterStop].entries()) {
    const end=index===r.memory.length;
    const seen=end?n:index+Number(overlap);
    const live=retained?seen:Number(overlap&&!end);
    assert.deepEqual([p.afterResets,p.starts,p.first,p.stops,p.contexts,p.connectionMarkers,p.firstRequestMarkers,p.previousObject],
      [end?null:index,seen,seen,seen-live,(1<<live)-1,live,live,0]);
    if(end)assert.equal(p.owners,0);
  }
  const f=r.final,o=r.owners;
  for(const key of ['opened','closed','scopes','disposed','aborted'])assert.equal(f[key],n);
  for(const key of ['duplicate','requestDuplicate','inFlight'])assert.equal(f[key],0);
  for(const key of ['active','managed','queued','running','exchanges','retire','timeout'])assert.equal(o[key],0);
  assert.equal(f.checks,overlap?19:1);
  assert.equal(o.cancel,f.canceled);
  assert.equal(o.enqueue,lease?6:4);
  assert.equal(f.requests,f.released);
  assert.equal(o.start,o.finish);
  assert.deepEqual([o.starts,o.stops,o.disposed,o.closed],[n,retained?0:n,n,n]);
  requests+=f.requests;
  dispatches+=o.start;
  checks+=f.checks;
}
assert.equal(remaining.size,0);
assert.deepEqual([requests,dispatches,checks],[576,1212,132]);
console.log('Verified 24 expiry cases, 60 connections and 54 lost polls.');
