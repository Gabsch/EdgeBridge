// Verify the recorded relationship between captures. No network or provider identity.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyPair } from '../../deploy/cloudflare/capture.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const local = read('../../deploy/cloudflare/local-evidence.json');
const direct = read('direct.json');
const site = read('sites.json');
assert.equal(local.deployed, false);
assert.equal(direct.compatibilityDate, local.compatibilityDate);
assert.equal(direct.localReference.labManifestSha256, local.lab.manifestSha256);
assert.equal(direct.localReference.ordersManifestSha256, local.orders.manifestSha256);
for (const [role, count] of Object.entries({lab:7, orders:13, inventory:1, caller:2})) {
  const script = direct.scripts[role];
  assert.equal(script.uploaded, true);
  assert.equal(script.workersDev, false);
  assert.equal(script.previewURLs, false);
  assert.equal(script.downloadedHashesMatch, true);
  assert.equal(script.verifiedModuleCount, count);
  assert.equal(Object.keys(script.moduleHashes).length, count);
  for (const hash of Object.values(script.moduleHashes)) assert.match(hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(script.compatibilityFlags, local[role]?.flags ?? []);
  if (role !== 'caller') assert.deepEqual(script.moduleHashes, local.wrangler[role].moduleHashes);
}
const pair = verifyPair(direct.observed.lab, direct.localReference.assemblyId);
assert.deepEqual(direct.observed.lab, pair);
assert.deepEqual(pair, local.lab.pair);
assert.deepEqual(direct.localReference.ordersStatuses, local.orders.statuses);
assert.deepEqual(direct.observed.orders, local.orders.statuses);
assert.deepEqual(direct.observed.orders, [405,201,409,502,201]);
for (const [target, statuses] of Object.entries({
  lab:[200,200], inventory:[200,200,200,503], orders:direct.observed.orders
})) {
  const events = direct.sampledEvents[target];
  assert.deepEqual(events.map(e=>e.status).sort(), [...statuses].sort());
  for (const e of events) {
    assert.equal(e.target, target);
    assert.equal(e.outcome, 'ok');
    assert.equal(e.exceptions, 0);
    for (const ms of [e.wallMs, e.cpuMs]) assert.ok(Number.isFinite(ms) && ms>=0);
  }
}
assert.equal(direct.cleanupVerified && direct.triggerRemoved, true);
assert.equal(site.transport, 'binary-v2');
assert.equal(site.challengePair.length, pair.length);
for (const [index, result] of site.challengePair.entries()) {
  const {body} = pair[index];
  assert.equal(result.input, body.input);
  assert.equal(result.synchronous, body.output);
  assert.equal(result.asynchronous, body.asyncOutput);
  assert.equal(result.routeOutput, body.route.output);
  assert.equal(result.httpStatus, 200);
  assert.equal(result.aspNetCoreStatus, 200);
  assert.equal(result.disposals, 1);
  assert.ok(result.hostedScope > 0 && result.matchingLocalReplays === 4);
}
assert.deepEqual(site.bodyChecks, [
  { requestBytes:65536, status:200, exactEcho:true, disposals:1 },
  { requestBytes:65537, status:413, responseBytes:0, disposals:0 },
  { responseBytes:262144, status:200, exactText:true, disposals:1 }
]);
assert.equal(site.cases.length, 21);
assert.equal(new Set(site.cases).size, site.cases.length);
assert.equal(site.runs.length, 3);
const totals = {runs:1, passedObservations:site.browser.passed,
  failedObservations:site.browser.failed, inconclusiveObservations:site.browser.inconclusive,
  fullPassRuns:Number(site.browser.passed===site.cases.length)};
assert.equal(site.browser.passed+site.browser.failed+site.browser.inconclusive, site.cases.length);
for (const run of site.runs) {
  assert.match(run.verdicts, /^[PFI]{21}$/);
  assert.equal(run.reportStatus, 204);
  totals.runs++;
  totals.passedObservations += [...run.verdicts].filter(v=>v==='P').length;
  totals.failedObservations += [...run.verdicts].filter(v=>v==='F').length;
  totals.inconclusiveObservations += [...run.verdicts].filter(v=>v==='I').length;
  totals.fullPassRuns += Number(/^P+$/.test(run.verdicts));
}
assert.deepEqual(totals, site.totals);
assert.ok(site.cases.every((_,i)=>site.runs.some(run=>run.verdicts[i]==='P')));
console.log('Direct capture matches the local pair. Sites covers all 21 cases across runs.');
