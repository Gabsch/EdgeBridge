// The same fresh, trimmed document publish used by the live loopback suite.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {report} from '../../tools/compatibility/report.mjs';

const [bundle,log] = process.argv.slice(2);
const temp = mkdtempSync(join(tmpdir(),'eb-inspect-'));
try {
  const first = report(['--bundle',bundle,'--build-log',log]);
  assert.equal(first.artifact.httpTransport,true);
  assert.equal(first.artifact.reflectionDefault,false);
  assert.ok(first.analysis.contextTypes > 0 && first.analysis.json.explicitMetadata > 0);
  assert.ok(first.analysis.findings.some(f => f.api.endsWith('.PutAsJsonAsync') &&
    f.rule === 'explicit-metadata' && f.reachability === 'possible'));
  for (const feature of ['uploads','authentication','http','configuration'])
    assert.ok(first.analysis.features.find(f=>f.feature===feature).possible > 0);
  assert.ok(!first.analysis.findings.some(f=>f.rule==='anonymous-default'));
  assert.equal(first.capabilities.supplied,false);
  assert.doesNotMatch(JSON.stringify(first), /DocumentCheck|\.test|\.invalid|Bearer|\.csproj/);

  // The mixed profile exercises policy matching only. It is not a recorded
  // deployment of the document application.
  const profile = JSON.parse(readFileSync(new URL('../providers/mixed.json',import.meta.url)));
  const file = join(temp,'profile.json');
  const args = ['--bundle',bundle,'--profile',file,'--deployment',profile.deployment];
  const save = () => writeFileSync(file,JSON.stringify(profile));
  save();
  assert.throws(()=>report(args)); // different artifact
  profile.revision = first.artifact.sha256;
  save();
  assert.equal(report(args).capabilities.results[0].status,'unknown'); // stale probe
  profile.evidence[0].revision = profile.revision;
  save();
  const assessed = report(args).capabilities;
  assert.deepEqual(assessed.results.map(r=>r.status),['verified','unknown','needs-configuration','unsupported']);
  assert.throws(()=>report([...args.slice(0,-1),'unrelated']));
  assert.throws(()=>report([...args,'--profile',file]));

  const dir = join(temp,'copy');
  cpSync(bundle,dir,{recursive:true});
  const path = join(dir,'server/assemblies.js');
  const code = readFileSync(path,'utf8') + '\nthrow Error("Never execute this module");\n';
  writeFileSync(path,code);
  assert.throws(()=>report(['--bundle',dir])); // stale manifest
  const metadata = join(dir,'manifest.json');
  const manifest = JSON.parse(readFileSync(metadata));
  const module = manifest.files.find(f=>f.name==='assemblies.js');
  manifest.raw += Buffer.byteLength(code) - module.bytes;
  module.bytes = Buffer.byteLength(code);
  module.sha256 = createHash('sha256').update(code).digest('hex');
  writeFileSync(metadata,JSON.stringify(manifest));
  assert.throws(()=>report(['--bundle',dir])); // changed literal, even with updated outer digest
  console.log('PASS published document analysis, scoped profile controls and artifact rejection');
} finally { rmSync(temp,{recursive:true,force:true}); }
