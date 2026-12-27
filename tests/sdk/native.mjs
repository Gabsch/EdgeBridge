import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

const app = spawn('dotnet', ['Kestrel/bin/Release/net10.0/Kestrel.dll','--urls','http://127.0.0.1:0'], {
  timeout:20000, killSignal:'SIGKILL', stdio:['ignore','pipe','inherit']
});
const closed = once(app,'exit');
try {
  let checked = false;
  for await (const line of createInterface({input:app.stdout})) {
    const url = /Now listening on: (http:\/\/127\.0\.0\.1:\d+)/.exec(line)?.[1];
    if (!url) continue;
    const r = await fetch(url+'/hello/EdgeBridge',{signal:AbortSignal.timeout(5000)});
    assert.equal(r.status,200);
    assert.deepEqual(await r.json(),{message:'Hello EdgeBridge'});
    checked = true;
    break;
  }
  assert.ok(checked,'Kestrel did not serve the generated application');
  console.log('PASS generated Kestrel application');
} finally { app.kill(); await closed; }
