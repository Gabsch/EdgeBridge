// Run from the published Worker directory. Use TCP to control HTTP/1.1 framing exactly.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createConnection } from 'node:net';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';

async function raw(port, fields, body = '') {
  const socket = createConnection({host:'127.0.0.1', port});
  socket.setTimeout(8000, () => socket.destroy(Error('HTTP timeout')));
  try {
    await once(socket,'connect');
    socket.write(['POST /api/reverse/valid HTTP/1.1','Host: sample.invalid',
      ...fields,'Connection: close','',''].join('\r\n') + body);
    let response = '';
    for await (const chunk of socket) response += chunk.toString('latin1');
    return response;
  } finally { socket.destroy(); }
}

async function run(flags) {
  const files = JSON.parse(readFileSync('dist/manifest.json','utf8')).files;
  const modules = files.map(({name}) => '(name="'+name+'", '+(name.endsWith('.wasm')?'wasm':'esModule')+'=embed "dist/server/'+name+'")');
  writeFileSync('http.capnp', 'using W = import "/workerd/workerd.capnp";\n'+
    'const config :W.Config = (services=[(name="sample",worker=(compatibilityDate="2026-01-01",'+
    'compatibilityFlags='+JSON.stringify(flags)+',modules=['+modules.join(',')+']))],'+
    'sockets=[(name="http",address="127.0.0.1:0",http=(),service="sample")]);');
  const child = spawn(process.env.WORKERD ?? 'workerd',['serve','--control-fd=3','http.capnp'],
    {stdio:['ignore','inherit','inherit','pipe'],timeout:30000,killSignal:'SIGKILL'});
  const exit = once(child,'close');
  try {
    const reader = createInterface({input:child.stdio[3]});
    const [line] = await Promise.race([once(reader,'line'),exit.then(()=>{throw Error('No HTTP listener');})]);
    const {port} = JSON.parse(line);
    for (const [framing,fields,body] of [
      ['zero length',['Content-Length: 0'],''],
      ['absent',[],''],
      ['empty chunked',['Transfer-Encoding: chunked'],'0\r\n\r\n']
    ]) {
      const result = await raw(port,fields,body);
      assert.match(result,/^HTTP\/1\.1 405 /,framing + ' POST expected 405, got ' + result.split('\r\n')[0]);
      assert.match(result,/^allow: GET\r?$/im);
      assert.match(result,/^x-sample-scope: [1-9]\d*\r?$/im);
      console.log('PASS empty POST',framing,flags.join(','));
    }
    // A leading U+FEFF is part of the JSON string, not an encoding marker
    // for the hex-encoded inventory key. Only the exact SKU is limited.
    for (const [product,status] of [['Limited',409],['\uFEFFLimited',201]]) {
      const result = await fetch('http://127.0.0.1:' + port + '/api/orders', {
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({product,quantity:3}), signal:AbortSignal.timeout(8000)
      });
      assert.equal(result.status,status,'Inventory key must preserve a leading U+FEFF');
      const data = await result.json();
      if (status===201) assert.equal(data.product,product);
    }
    console.log('PASS distinct inventory keys with and without U+FEFF');
    // Refuse the known length without waiting for the upload. For an unknown
    // length, the first chunk fits exactly and the next byte crosses the cap.
    for (const [framing,fields,body] of [
      ['declared',['Content-Length: 65537'],''],
      ['mid-read',['Transfer-Encoding: chunked'],'10000\r\n'+'x'.repeat(65536)+'\r\n1\r\ny\r\n0\r\n\r\n']
    ]) {
      const result = await raw(port,fields,body);
      assert.match(result,/^HTTP\/1\.1 413 /,framing + ' expected 413, got ' + result.split('\r\n')[0]);
      assert.doesNotMatch(result,/^x-sample-scope:/im);
      console.log('PASS oversized POST',framing,flags.join(','));
    }
    const next = await raw(port,['Content-Length: 0']);
    assert.match(next,/^HTTP\/1\.1 405 /);
  } finally {
    child.kill(); await exit; rmSync('http.capnp',{force:true});
  }
}
await run(['new_module_registry','enable_request_signal']);
await run(['new_module_registry','enable_request_signal','nodejs_compat']);
