import {test} from 'node:test';
import assert from 'node:assert/strict';
import {read,check,verify,verifyProbes} from './verify.mjs';

test('both local runs',()=>assert.equal(check(read()).length,2));
test('hosted service can start on a fresh instance',()=>{
  const {begin,inspect}=read().trials[0];
  const trace=inspect.job.history[4].trace;
  trace.starts=trace.finishes=1;
  inspect.job.job=3;
  inspect.tool.tool=3;
  assert.equal(verify(begin,inspect).effects,1);
});
test('a different alarm preservation policy can be reported separately',()=>{
  const {begin,inspect}=read().trials[0];
  begin.probes[0].after=begin.probes[0].ready=null;
  inspect.probes[0].wake=null;
  assert.equal(verifyProbes(begin,inspect).erase.alarmPreserved,false);
});
for(const [name,alter] of [
  ['lost callback',(_,i)=>i.job.history.pop()],
  ['same Job activation',(_,i)=>i.job.history[4].job=1],
  ['same Tool activation',(_,i)=>i.job.history[5].info.tool=1],
  ['unproved abort',b=>b.replacedJob=false],
  ['missing receipt',b=>b.tool.receipts=0],
  ['duplicate receipt',(_,i)=>i.tool.receipts=2],
  ['duplicate effect',(_,i)=>i.tool.issued=2],
  ['wrong operation',(_,i)=>i.job.state.operation='wrong'],
  ['automatic retry',(_,i)=>i.job.history[4].info.isRetry=true],
  ['third alarm',(_,i)=>i.job.before=i.at+1000],
  ['lost response unseen',b=>b.job.lost.status=200],
  ['deployment drift',(_,i)=>i.job.history[2].assembly='wrong'],
  ['approval revision',(_,i)=>i.job.history[1].signal.revision=1],
  ['leaked operation',(_,i)=>i.job.history[5].trace.pending[4]=1],
  ['deadline moved',b=>b.job.alarm++],
  ['quiet interval too short',b=>b.end=b.job.alarm-9000],
  ['inspection before completion',(_,i)=>i.at=i.job.history[5].committedAt-1]
])test('reject '+name,()=>{
  const {begin,inspect}=read().trials[0];
  alter(begin,inspect);
  assert.throws(()=>verify(begin,inspect));
});
for(const [name,alter] of [
  ['untested erase case',(_,i)=>i.probes[0].wake=null],
  ['unread generation',(_,i)=>i.probes[0].wake.generation=1],
  ['early inspection',(_,i)=>i.probes[1].at=1],
  ['unexpected explicit cancellation wake',(_,i)=>i.probes[1].wake=i.probes[0].wake],
  ['uncleared alarm',(_,i)=>i.probes[0].after=1],
  ['unexpected failure to erase',b=>b.probes[0].erased=false]
])test('reject '+name,()=>{
  const {begin,inspect}=read().trials[0];
  alter(begin,inspect);
  assert.throws(()=>verifyProbes(begin,inspect));
});
