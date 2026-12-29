import {test} from 'node:test';
import assert from 'node:assert/strict';
import {paced,run} from './paced.mjs';

test('admit another holder when headers arrive with the previous body still pending',async()=>{
  const opens=[],bodies=[];
  const gate=paced({fetch(url){
    const path=new URL(url).pathname;
    if(path==='/ready') return new Response('ready');
    const {promise,resolve}=Promise.withResolvers();
    opens.push(()=>resolve(new Response(new ReadableStream({
      start(c){bodies.push(()=>{c.enqueue(new Uint8Array([1]));c.close();});}
    }))));
    return promise;
  }});
  const first=gate.fetch('https://app.invalid/work/9');
  const second=gate.fetch('https://app.invalid/work/10');
  const barrier=gate.fetch('https://app.invalid/ready');
  await Promise.resolve();
  assert.equal(opens.length,1);
  opens[0]();
  const a=await first;
  await Promise.resolve();
  assert.equal(opens.length,2);
  opens[1]();
  const b=await second;
  assert.equal(await (await barrier).text(),'ready');
  assert.ok(!a.bodyUsed && !b.bodyUsed);
  bodies.forEach(close=>close());
  assert.deepEqual(await a.bytes(),new Uint8Array([1]));
  assert.deepEqual(await b.bytes(),new Uint8Array([1]));
});

test('stop admission on 421, request release once and preserve the prior response check',async()=>{
  for (const corrupt of [false,true]) {
    const owner=crypto.randomUUID(),wrong=crypto.randomUUID();
    let release,opens=0,releases=0;
    const r=await run({APP:{fetch(url) {
      const path=new URL(url).pathname;
      const headers={'x-isolate':owner};
      if(path==='/release') {releases++; release(); return new Response('ok',{headers});}
      const i=Number(path.split('/').pop());
      if(i<9) return new Response('bound-'+i,{headers});
      opens++;
      if(i===9) return new Response(new ReadableStream({start(c) {
        release=()=>{c.enqueue(new Uint8Array([1,corrupt?8:9])); c.close();};
      }}),{headers});
      return new Response(null,{status:421,headers:{'x-isolate':wrong}});
    }}});
    assert.equal(opens,2);
    assert.equal(releases,1);
    assert.equal(r.isolates,2);
    assert.equal(r.outcome,corrupt?'FAIL':'INCONCLUSIVE');
    assert.equal(r.reason,corrupt?'response-9-200':'split');
  }
});
