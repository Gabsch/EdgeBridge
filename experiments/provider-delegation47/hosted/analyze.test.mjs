import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyze,load,csv,provenance} from './analyze.mjs';
import {median,compare} from './compare.mjs';
const h=load();
const copy=()=>structuredClone(h);
test('all 48 planned steps retained even if no result',()=>{
 const a=analyze(h);
 assert.equal(a.diagnostics.length,48);assert.equal(a.pairs.length,12);
 assert.equal(new Set(a.diagnostics.map(r=>r.id)).size,48);
 assert.equal(a.batches.reduce((n,b)=>n+b.verified,0),a.diagnostics.filter(r=>r.result==='verified').length);
});
for(const f of ['captureDate','observersAgree','versionsMatched','clock']){
 test('reject missing '+f,()=>{const t=copy();delete t[f];assert.throws(()=>provenance(t));});
}
test('reject incorrect stage bytes',()=>{const t=copy();t.moduleHashes.roles['roles.mjs']='changed';assert.throws(()=>provenance(t));});
test('reject missing minute',()=>{const t=copy();t.waves.splice(1,1);assert.throws(()=>provenance(t));});
test('reject failed caller',()=>{const t=copy();t.events.caller[0].outcome='exception';assert.throws(()=>provenance(t));});
test('reject undefined clock origin',()=>{const t=copy();t.clock=null;assert.throws(()=>provenance(t));});
test('reject changed payload',()=>{
 const t=copy(),body=t.waves.slice(0,6).flatMap(w=>w.rows??[]).find(o=>o.record?.[1].length);
 body.record[0][1]=body.record[0][1].replace('262144','262143');
 assert.throws(()=>analyze(t));
});
test('an outer failure retains rows without producing any eligible pair',()=>{
 const t=copy();t.waves[0]={phase:0,error:'control'};
 const a=analyze(t);
 assert(!a.pairs.slice(0,2).some(p=>p.eligible));
 assert.equal(a.batches[0].verified,0);assert.equal(a.diagnostics.length,48);
});
test('incomplete phase invalidates both pairs',()=>{
 const t=copy();const w=t.waves.find(w=>w.phase<6&&w.rows&&!w.rows.some(r=>r.error));
 w.rows[7]={id:w.rows[7].id,error:'call'};
 const a=analyze(t);assert.equal(a.batches[w.phase].verified,7);
 assert(a.pairs.filter(p=>p.phase===w.phase).every(p=>!p.eligible&&p.elapsedMs===null&&p.cpuMs===null));
});
test('timed result on a fresh instance is excluded',()=>{
 const t=copy();const p=analyze(h).pairs.find(p=>p.eligible);
 const list=t.waves[p.phase].rows;
 for(const [i,row] of list.slice(list.findIndex(r=>'step/'+r.id===p.candidate)).entries())row.instance=99+i;
 assert.equal(analyze(t).pairs.find(x=>x.stock===p.stock).eligible,false);
});
test('missing CPU records cannot become zeros',()=>{
 const t=copy();t.events.app=[];
 assert(analyze(t).pairs.every(p=>!p.cpu&&p.cpuMs===null));
 assert(compare(t).metrics.filter(g=>g.clock==='cpuMs').every(m=>m.pairs===0&&m.stock===null&&m.candidate===null));
});
test('duplicate child events never count twice',()=>{
 const t=copy();t.events.app.push(...structuredClone(t.events.app));
 assert(analyze(t).pairs.every(p=>!p.cpu));
});
test('failed durable report cannot claim completion',()=>{
 const t=copy();t.waves[7].status=503;
 assert.deepEqual(analyze(t).durable,{job:null,probes:null});
});
test('the diagnostic and managed verdicts are independent',()=>{
 const t=copy();t.waves[7].payload={...t.waves[7].payload,probes:[]};
 const a=analyze(t);assert.equal(a.durable.probes,null);assert.deepEqual(a.durable.job,analyze(h).durable.job);
});
test('medians retain zeros and reject missing clocks',()=>{
 assert.equal(median([]),null);assert.equal(median([0,5]),2.5);
 assert.equal(median([10,1,2]),2);assert.throws(()=>median([null,2]));
});
test('spreadsheet export rejects formula and delimiter strings',()=>{
 for(const t of ['=1','+1','-1','@sum','1,2','1\n2','"1"'])assert.throws(()=>csv([{id:t}]));
});
test('receipt replay needs matching operation and revision',()=>{
 const t=copy();t.waves[7].payload.job.history.at(-1).signal.revision--;
 assert.equal(analyze(t).durable.job,null);
});
test('second effect invalidates state result alone',()=>{
 const t=copy();t.waves[7].payload.tool.issued=2;
 assert.equal(analyze(t).durable.job,null);assert.deepEqual(analyze(t).durable.probes,analyze(h).durable.probes);
});
test('restarted tool is independently required',()=>{
 const t=copy();t.waves[7].payload.job.history.at(-1).info.tool=t.waves[6].payload.tool.tool;
 assert.equal(analyze(t).durable.job,null);
});
test('probe must name the generation woken',()=>{
 const t=copy();t.waves[7].payload.probes[0].wake.generation=1;
 assert.equal(analyze(t).durable.probes,null);
});
test('wall and CPU eligibility use independent clocks',()=>{
 const t=copy();t.events.app.forEach(e=>e.wallMs=null);
 const a=analyze(t);assert(a.pairs.every(p=>p.wallMs===null));assert.equal(a.pairs.filter(p=>p.cpu).length,10);
});
test('prior failure and current success are different observations',async()=>{
 const {prior}=await import('./prior.mjs');const rows=prior(h);
 assert.deepEqual(rows.map(r=>r.oldOutcome),[...Array(6).fill('ok'),'exceededCpu']);
 assert.deepEqual(rows.map(r=>r.currentOutcome),Array(7).fill('ok'));
 assert.equal(rows[0].oldCPU,1554);assert.equal(rows[0].currentCPU,4);
 assert.equal(rows[6].oldCPU,147);assert.equal(rows[6].currentCPU,113);
});
