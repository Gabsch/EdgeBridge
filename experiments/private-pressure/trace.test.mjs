import {test} from 'node:test';
import assert from 'node:assert/strict';
import {operation,observe,receive,slot,verifyTrace} from './trace.mjs';

function example(mode) {
  const rows=Array.from({length:35},(_,id)=>({
    ...operation(id),context:mode==='inline'?0:id+1,marker:1,end:'eof',
    status:({24:503,26:499,27:499,28:502})[id] ?? 200,
    bytes:[...Array(9).fill(7),...Array(15).fill(2),0,8,0,0,10,262144,8,8,13,2,165][id],
    sends:Number(id<=8 || [25,26,27,28,30,31].includes(id)),
    abort:({26:1,27:2})[id] ?? 0
  }));
  return {mode,rows};
}

test('require both a complete operation log and the right identity control',()=>{
  for (const mode of ['inline','loopback']) {
    const trace=example(mode);
    verifyTrace(trace,mode);
    assert.throws(()=>verifyTrace(trace,mode==='inline'?'loopback':'inline'));
    for (const [id,change] of [
      [9,{bytes:1}],[10,{end:'broken'}],[11,{end:'pending'}],[32,{id:5}],
      [33,{marker:2}],[33,{status:421}],[33,{context:-1}],[33,{bytes:0}],
      [25,{abort:1}],[26,{abort:2}],[27,{abort:1}],[28,{sends:0}],[30,{wrong:1}],
      [29,{bytes:262143}],[31,{context:mode==='inline'?1:0}]
    ]) {
      const bad=structuredClone(trace);
      Object.assign(bad.rows[id],change);
      assert.throws(()=>verifyTrace(bad,mode));
    }
  }
  const bad=example('loopback');
  bad.rows[17].context=999;
  assert.throws(()=>verifyTrace(bad,'loopback'),/owner/);
  bad.rows[17].context=bad.rows[16].context;
  assert.throws(()=>verifyTrace(bad,'loopback'),/reuse/);
  assert.throws(()=>slot('/work/32'),/operation/);
});

test('preserve the early ACK on a later stream failure',async()=>{
  const row=operation(slot('/work/9'));
  const reply=await receive(()=>new Response(new ReadableStream({
    start(c){ c.enqueue(Uint8Array.of(1)); },
    pull(c){ c.error(Error('lost')); }
  }),{headers:{'x-isolate':'a'}}),row,new Map());
  await assert.rejects(reply.arrayBuffer(),/lost/);
  assert.deepEqual([row.status,row.marker,row.end,row.bytes],[200,1,'broken',1]);
});

test('distinguish a missing release, a split release and a completed release',async()=>{
  const markers=new Map([['a',1]]);
  const attempt=()=>operation(slot('/release'));
  const rejected=attempt(),split=attempt(),normal=attempt();
  await assert.rejects(receive(()=>{throw Error('refused');},rejected,markers));
  const other=await receive(()=>new Response('wrong',{status:421,headers:{'x-isolate':'b'}}),split,markers);
  await other.body.cancel();
  const empty=attempt();
  await receive(()=>new Response(null,{status:421,headers:{'x-isolate':'b'}}),empty,markers);
  assert.deepEqual([empty.status,empty.marker,empty.end,empty.bytes],[421,2,'eof',0]);
  const unknown=attempt();
  await receive(()=>new Response(null,{status:421,headers:{'x-isolate':'c','x-unclaimed':'1'}}),unknown,markers);
  assert.deepEqual([unknown.status,unknown.marker,unknown.context,unknown.end],[421,0,-1,'eof']);
  const ok=await receive(()=>new Response('ok',{headers:{'x-isolate':'a'}}),normal,markers);
  await ok.arrayBuffer();
  assert.deepEqual([rejected,split,normal].map(r=>[r.status,r.marker,r.end,r.bytes]),
    [[0,0,'rejected',0],[421,2,'cancel',0],[200,1,'eof',2]]);
});

test('record the actual binding route and abort phase on its originating slot',async()=>{
  for (const [id,route,phase,wrong] of [[26,'headers/26',1,0],[27,'body/27',2,0],[25,'ok/30',0,1]]) {
    const row=operation(id), abort=new AbortController();
    const origin=observe({fetch(){
      if (phase===1) abort.abort();
      return new Response(null);
    }},row);
    await origin.fetch(new Request('https://dependency.invalid/'+route,{signal:abort.signal}));
    if (phase===2) abort.abort();
    assert.deepEqual([row.sends,row.abort,row.wrong],[1,phase,wrong]);
  }
});
