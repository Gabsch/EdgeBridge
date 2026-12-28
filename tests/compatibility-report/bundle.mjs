// The same fresh, trimmed document publish used by the live loopback suite.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {report} from '../../tools/compatibility/report.mjs';

const [bundle,log,sdkReport] = process.argv.slice(2);
const temp = mkdtempSync(join(tmpdir(),'eb-inspect-'));
try {
  // Compare the isolated NuGet consumer's opt-in output with the standalone
  // tool. Only the subsequent CLI invocation has the full build log.
  assert.ok(sdkReport, 'No compatibility report from the packed SDK');
  assert.equal(statSync(sdkReport).mode & 0o077,0);
  assert.deepEqual(JSON.parse(readFileSync(sdkReport,'utf8')),report(['--bundle',bundle]));
  const first = report(['--bundle',bundle,'--build-log',log]);
  assert.equal(first.artifact.httpTransport,true);
  assert.equal(first.artifact.reflectionDefault,false);
  assert.ok(first.analysis.contextTypes > 0 && first.analysis.json.explicitMetadata > 0);
  const contexts = first.analysis.json.contexts;
  assert.equal(contexts.length, first.analysis.contextTypes);
  assert.equal(contexts.reduce((sum,c)=>sum+c.typedAccessors,0), first.analysis.typedAccessors);
  assert.ok(contexts.some(c=>c.objectFactories>0 && c.objectWriters>0 && c.propertyInitializers>0));
  assert.ok(contexts.every(c=>!c.symbol));
  // The document app's static Wire field and generated Default are cached.
  assert.equal(first.analysis.json.setup.findings.length,0);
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

  // With a custom bundle destination, protect both the Worker and the default
  // publish tree. Never leave a stale verdict on an unreadable bundle.
  const publish = join(temp,'publish'), obj = join(temp,'private');
  mkdirSync(publish);
  mkdirSync(obj);
  const output = root => join(root,'edgebridge-compatibility.json');
  const reject = (root,enabled) => {
    const tool = join(import.meta.dirname,'../../tools/compatibility/publish.mjs');
    const run = spawnSync(process.execPath,[tool,root,publish,dir,enabled],{encoding:'utf8'});
    assert.equal(run.status,1);
    assert.match(run.stderr,/error EB011:/);
    assert.doesNotMatch(run.stdout + run.stderr,/sensitive|eb-inspect-|DocumentCheck/);
  };
  for (const root of [publish,dir]) {
    cpSync(sdkReport,output(root));
    reject(root,'false');
    assert.deepEqual(readFileSync(output(root)),readFileSync(sdkReport));
  }
  cpSync(sdkReport,output(obj));
  reject(obj,'true');
  assert.ok(!existsSync(output(obj)));
  writeFileSync(output(obj),'sensitive user file');
  reject(obj,'true');
  assert.equal(readFileSync(output(obj),'utf8'),'sensitive user file');
  console.log('PASS published document analysis, scoped profile controls and artifact rejection');
} finally { rmSync(temp,{recursive:true,force:true}); }
