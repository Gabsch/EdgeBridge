import {read,check} from './verify.mjs';
import {summary} from './summary.mjs';
import {pack,unpack} from '../bursts/binding/schedule.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
test('archive contains a full set of matched observations',()=>{
 const groups=summary(read());
 assert.equal(groups.length,12);
 assert(groups.every(x=>x.n===12));
});
function row(d,name='fixed',route='bytes',mode='declared'){
 return d.runs.at(-1).rows.find(o=>o.name===name&&o.route===route&&o.mode===mode&&o.kind!=='warmup');
}
function mutate(d,alter,name,route,mode){
 const r=row(d,name,route,mode),un=unpack(r.record);
 alter(un,un.rows[0]);
 r.record=pack(un);
}
for(const [description,change] of [
 ['runtime version',d=>d.version='other'],
 ['source change',d=>d.fixture['source.mjs']='other'],
 ['module change',d=>d.digests['index.js']='other'],
 ['missing flag observation',d=>d.runs.shift()],
 ['lost sample',d=>d.runs.at(-1).rows.splice(5,1)],
 ['wrong salt',d=>row(d).salt++],
 ['mixed routing',d=>row(d).route='http'],
 ['warm instance reset',d=>mutate(d,un=>un.starts=1)],
 ['pending work',d=>mutate(d,un=>un.pending[4]++)],
 ['missing EOF',d=>mutate(d,(_,j)=>j.eof=0)],
 ['locked stream',d=>mutate(d,(_,j)=>j.unlocked--)],
 ['silent reader fallback',d=>mutate(d,(_,j)=>j.reader='default')],
 ['unexpected coalescing',d=>mutate(d,(_,j)=>j.reads--,'fixedFragments')],
 ['unexpected reader call',d=>mutate(d,(_,j)=>j.sends++)],
 ['bad managed prefix',d=>mutate(d,un=>un.text=un.text.replace(' 257 ',' 256 '),'declaredPause')],
 ['missing source cancellation',d=>d.runs.at(-1).facts.find(x=>x.shape==='declaredPause').aborted=false],
 ['uncaught producer fault',d=>mutate(d,un=>un.text=un.text.replace('http-error','canceled'),'declaredFault')],
 ['lost source record',d=>d.runs.at(-1).facts.pop()],
 ['double source call',d=>d.runs.at(-1).facts.push(d.runs.at(-1).facts.at(-1))],
 ['incomplete RPC disposal',d=>row(d).note.disposed=false],
 ['undetected unsupported signal',d=>d.runs[0].rows.find(r=>r.route==='response').note.error=null],
 ['negative CPU counter',d=>row(d).cpuTicks=-1],
 ['invalid elapsed clock',d=>row(d).elapsedUs=-1]
])test('reject '+description,()=>{const d=read();change(d);assert.throws(()=>check(d));});
test('every timed combination occupies every position once per shape and runtime',()=>{
 for(const r of read().runs.filter(x=>x.opt==='both')){
   for(const name of ['fixed','fixedFragments']){
     const rows=r.rows.filter(x=>x.name===name&&x.kind==='timed');
     for(let position=0;position<6;position++){
       const at=rows.filter((_,index)=>index%6===position);
       assert.equal(new Set(at.map(x=>x.route+'/'+x.mode)).size,6);
       assert.equal(new Set(at.map(x=>x.salt)).size,6);
     }
   }
 }
});
test('both enabled configurations propagate each cancellation to the test producer',()=>{
 for(const r of read().runs.filter(x=>x.opt==='app'||x.opt==='both')){
   assert.equal(r.facts.filter(x=>x.aborted).length,12);
   assert.equal(r.facts.filter(x=>x.shape==='before'&&x.result==='returned').length,4);
 }
});
