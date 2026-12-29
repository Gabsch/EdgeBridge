import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {report} from '../../tools/compatibility/report.mjs';

const [native, bundle, published] = process.argv.slice(2);
for (const args of [['--dll',native], ['--bundle',bundle]]) {
  const clean = report(args);
  if (args[0] === '--bundle') {
    assert.equal(clean.artifact.reflectionDefault,false);
    assert.deepEqual(clean,JSON.parse(readFileSync(published,'utf8')));
  }
  const json = report([...args,'--symbols']).analysis.json;
  assert.equal(json.readerRisks.findings.length,1);
  const [{context, parent, child, ...location}] = json.readerRisks.findings;
  assert.deepEqual([context,parent,child],['ContractCheck.WriteFirst','ContractCheck.Snapshot','ContractCheck.Settings']);
  assert.ok(json.contexts.some(c=>c.type===location.type && c.module===location.module && c.symbol===context));
  assert.ok(location.method>0 && location.ilOffset>=0 && location.writerMethod>0);
  assert.deepEqual(clean.analysis.json.readerRisks.findings,[location]);
  assert.doesNotMatch(JSON.stringify(clean),/ContractCheck|WriteFirst|Snapshot|ExplicitShared/);
}
console.log('PASS reader metadata review on desktop DLL, trimmed Worker and packed SDK');
