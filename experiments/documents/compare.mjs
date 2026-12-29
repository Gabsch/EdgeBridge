// One SDK publish, two independent verifiers with fresh disposable state.
// Only fixed summaries may leave each test process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const pressure = process.argv[2] === '--pressure';
const operation = pressure ? 'authenticated-transfer' : 'authenticated-analysis';
const verify = fileURLToPath(new URL('./verify.mjs',import.meta.url));
const hosts = ['workerd','workerd+node'];
let artifact, baseline;
for (const mode of ['base64-v1','binary-v2']) {
  const child = spawnSync(process.execPath,[verify,...process.argv.slice(2),'--transport='+mode],
    {encoding:'utf8',stdio:['ignore','pipe','inherit']});
  assert.equal(child.status,0,'Document verifier failed for ' + mode);
  const rows = child.stdout.trim().split('\n').map(line=>JSON.parse(line));
  const manifest = rows.shift();
  assert.match(manifest.sdkModulesSha256,/^[a-f0-9]{64}$/);
  if (!artifact) {
    artifact = manifest;
    console.log(JSON.stringify({operation, ...artifact}));
  }
  assert.deepEqual(manifest,artifact);
  const parity = hosts.map(label=>{
    const host = rows.filter(r=>r.label===label);
    const starts = host.filter(r=>r.selected);
    assert.equal(starts.length,pressure ? 1 : 2);
    for (const proof of starts) {
      assert.equal(proof.selected,mode);
      assert.equal(proof.handshakes,1);
      assert.ok(proof.requests>0);
    }
    const timing = host.find(r=>r.operation===operation);
    assert.equal(timing.warm,24);
    const result = pressure ? host.find(r=>r.operation==='mixed-pressure') : host.find(r=>r.isolated);
    const scopes = pressure ? result.scopes : result;
    assert.equal(scopes.disposed,scopes.logged);
    const common = {label,handshakes:starts.length,requests:starts.map(r=>r.requests),upstreamAborts:result.upstreamAborts,
      disposedAtCheckpoint:scopes.disposed};
    const checks = pressure
      ? {...common,uploadBytes:timing.uploadBytes,replyBytes:timing.replyBytes,empty503:result.empty503,
          textLimit:result.textLimit.statuses,live:result.budget.live,abandoned:result.budget.abandoned}
      : {...common,anonymous:result.anonymous,forbidden:result.forbidden,
          isolated:result.isolated,siblings:result.siblings,recoveries:result.recoveries};
    console.log(JSON.stringify({selected:starts[0].selected,...checks,warm:timing.warm,
      wallMs:pressure ? timing.warmMs : timing.warmMs.wall}));
    return checks;
  });
  if (!pressure) {
    const restart = rows.find(r=>r.fullRestart);
    assert.equal(restart.revoked,401);
    parity.push(restart);
    console.log(JSON.stringify({mode,...restart}));
  }
  if (baseline) assert.deepEqual(parity,baseline);
  baseline = parity;
}
