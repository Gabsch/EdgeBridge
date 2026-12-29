import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {report} from '../../tools/compatibility/report.mjs';

const dll = join(import.meta.dirname, 'fixture/bin/Release/net10.0/Fixture.dll');
const scan = (...args) => report(['--dll',dll,...args]);
const json = analysis => analysis.findings.filter(f => f.feature === 'json' && f.reachability === 'possible');
const cli = (...args) => spawnSync(process.execPath, [join(import.meta.dirname,'../../tools/compatibility/report.mjs'),...args],
  {encoding:'utf8'});

test('compiled application, including an anonymous revision input beside generated contexts', () => {
  const r = scan('--symbols');
  const analysis = r.analysis;
  assert.equal(analysis.roots, 1);
  assert.equal(analysis.contextTypes, 3);
  assert.equal(analysis.json.possibleCalls, 3);
  assert.equal(analysis.json.directContextAccessors, 2);
  assert.equal(analysis.json.review, 1);
  assert.equal(analysis.json.anonymousDefaults, 1);
  assert.ok(analysis.features.every(f => f.possible > 0 && f.status === 'unknown'));
  const calls = json(analysis);
  const revision = calls.find(f=>f.symbol === 'Fixture.RevisionStamp::Create');
  assert.equal(revision.rule, 'anonymous-default');
  assert.equal(revision.contract, 'default-options');
  assert.ok(revision.anonymous);
  assert.ok(revision.path.some(m=>m.includes('<AnalyzeAsync>') && m.endsWith('::MoveNext')));
  assert.equal(revision.path[0], 'Fixture.Program::Main');
  const explicit = calls.find(f=>f.symbol.endsWith('::WithMetadata'));
  assert.ok(explicit.directContextAccessor && explicit.rule === 'explicit-metadata');
  assert.ok(explicit.path.some(m=>m.includes('b__') && m.endsWith('::MoveNext')));
  assert.ok(analysis.findings.some(f=>f.symbol.endsWith('::Unused') && f.reachability === 'unlinked'));
  assert.ok(analysis.findings.some(f=>f.symbol.includes('<Overload>') && f.reachability === 'unlinked'));
  assert.ok(!analysis.findings.some(f=>f.api.includes('HasJsonContentType') || f.api.includes('NonJson')));
  assert.doesNotMatch(JSON.stringify(r), /EDGE_REPORT_CANARY|analysis\.invalid|Synthetic:Token/);
});

test('explicit roots, method group captures, closed interfaces, JSON-only HTTP dependency', () => {
  const control = name => scan('--root','Fixture.Controls::' + name,'--symbols').analysis;
  assert.deepEqual(json(control('Capture')).map(f=>f.rule), ['review-resolver']);
  assert.deepEqual(json(control('ThroughInterface')).map(f=>f.symbol), ['Fixture.Writer::Write']);
  assert.equal(control('Fetch').features.find(f=>f.feature==='http').possible, 1);
  const generated = scan('--root','Fixture.RevisionStamp::WithMetadata').analysis;
  assert.equal(generated.json.review, 0);
  assert.equal(generated.json.explicitMetadata, 1);
  assert.throws(()=>scan('--root','Fixture.Documents::Overload'));
  assert.throws(()=>scan('--root','Fixture.Missing::Root'));
});

test('options and context construction stay distinct from serializer calls and cached metadata', () => {
  const analysis = scan('--symbols').analysis;
  const setup = analysis.json.setup;
  const linked = setup.findings.filter(f => f.reachability === 'possible');
  assert.deepEqual([setup.options, setup.contexts, setup.unlinked], [1,1,2]);
  assert.deepEqual(linked.map(f=>f.api), ['JsonSerializerOptions','JsonSerializerContext subclass']);
  assert.ok(linked.every(f=>f.path[0] === 'Fixture.Program::Main' &&
    f.symbol.includes('<UploadAsync>') && f.symbol.endsWith('::MoveNext')));
  assert.notEqual(linked[0].ilOffset, linked[1].ilOffset);
  assert.ok(json(analysis).some(f=>f.symbol === linked[0].symbol && f.rule === 'explicit-metadata'));
  assert.ok(setup.findings.every(f=>!f.symbol.endsWith('::.cctor')));
  const root = name => scan('--root', 'Fixture.Controls::' + name).analysis.json;
  const fresh = root('Fresh'), cached = root('Cached'), capture = root('Capture');
  assert.deepEqual([fresh.explicitMetadata, cached.explicitMetadata], [1,1]);
  assert.deepEqual([fresh.setup.options, fresh.setup.contexts], [0,1]);
  assert.deepEqual([cached.setup.options, cached.setup.contexts], [0,0]);
  assert.deepEqual([capture.setup.options, capture.setup.contexts], [1,0]);
  assert.equal(scan('--root','Fixture.RevisionStamp::WithMetadata').analysis.json.setup.contexts, 0);
});

test('CLI is redacted by default, including failures, with no executable target needed', () => {
  const dir = mkdtempSync(join(tmpdir(),'eb-private-'));
  try {
    const file = join(dir,'sensitive.dll'), log = join(dir,'build.log');
    writeFileSync(file, 'MZsensitive');
    writeFileSync(log, 'EdgeBridge : error EB005: sensitive\nCSC : warning IL2026: sensitive');
    const r = cli('--dll',dll,'--build-log',log);
    assert.equal(r.status, 0);
    const parsed = JSON.parse(r.stdout);
    assert.equal(parsed.diagnostics.errors, 1);
    assert.equal(parsed.diagnostics.trimWarnings, 1);
    assert.equal(parsed.analysis.json.review, 1);
    assert.ok(parsed.analysis.findings.every(f=>!f.symbol && !f.path && f.method > 0));
    assert.ok(parsed.analysis.json.setup.findings.every(f=>!f.symbol && !f.path && f.method > 0));
    const forbidden = /Fixture|RevisionStamp|\.invalid|CANARY|sensitive|eb-private-|\.csproj/;
    assert.doesNotMatch(r.stdout+r.stderr, forbidden);
    assert.equal(report(['--build-log',log]).analysis, null);
    for (const bad of [['--dll',file],['--dll',dll,'--dll',dll],['--dll',dll,'--root','sensitive'],
      ['--bundle','sensitive','--dll',dll],['--build-log',log,'--build-log',log]]) {
      const result = cli(...bad);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.doesNotMatch(result.stderr, forbidden);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('object contract bindings are assembly evidence independent of invocation or root', () => {
  const full = scan('--symbols').analysis.json.contexts;
  const summary = Object.fromEntries(full.map(c=>[c.symbol, [c.objectFactories,
    c.propertyInitializers, c.objectWriters, c.unresolvedBindings]]));
  assert.deepEqual(summary, {
    'Fixture.ReportJson':[2,2,2,0],
    'Fixture.ReadContext':[1,1,0,1],
    'Fixture.WriteContext':[1,0,1,0]
  });
  const redacted = scan('--root','Fixture.RevisionStamp::Create').analysis.json.contexts;
  assert.deepEqual(redacted, full.map(({symbol,...row})=>row));
  assert.ok(redacted.every(c=>c.module===1 && c.type>0 && c.typedAccessors>0));
  assert.equal(new Set(redacted.map(c=>c.type)).size, 3);
});

test('reader inventory follows emitted collection factories and keeps contexts separate', () => {
  const members = join(import.meta.dirname, 'members/bin/Release/net10.0/Members.dll');
  const args = ['--dll',members, '--root','Fixture.RevisionStamp::Create'];
  const inspect = (...params) => scan(...args,...params).analysis.json;
  const full = inspect('--symbols');
  const rows = full.readerRisks.findings;
  const mixed = full.contexts.find(c=>c.symbol==='MemberFixture.Mixed');
  assert.equal(full.possibleCalls,1);
  // Two direct members, List<T>, T[], and an IReadOnlyDictionary<string,List<T>>.
  // Ignore, WhenReading, the property converter, the recursive Folder and a
  // second context with complete metadata must contribute no finding.
  assert.deepEqual(rows.map(f=>f.collectionDepth),[0,0,1,1,2]);
  assert.equal(new Set(rows.map(f=>f.ilOffset)).size,5);
  for (const row of rows) {
    assert.equal(row.module,2);
    assert.equal(row.type,mixed.type);
    assert.equal(row.context,'MemberFixture.Mixed');
    assert.equal(row.parent,'MemberFixture.Folder');
    assert.equal(row.child,'MemberFixture.Leaf');
    assert.ok(row.method>0 && row.writerMethod>0 && row.method!==row.writerMethod);
  }
  const clean = inspect();
  assert.deepEqual(clean.readerRisks.findings, rows.map(({context,parent,child,...location})=>location));
  assert.doesNotMatch(JSON.stringify(clean),/MemberFixture|Mixed|Folder|Leaf|MemberNameCanary|Converted/);
  assert.deepEqual(scan().analysis.json.readerRisks.findings,[]);
});
