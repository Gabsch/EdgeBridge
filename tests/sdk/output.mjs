import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, statSync, writeFileSync, rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [bundle,version,reportFile] = process.argv.slice(2);
const path = resolve(bundle);
const dir = resolve(process.env.NUGET_PACKAGES);
const location = id => join(dir,'edgebridge.'+id,version);
for (const id of ['sdk','aspnetcore','runtime.mono','cloudflare']) {
  for (const name of ['LICENSE','THIRD-PARTY-NOTICES.md'])
    assert.ok(statSync(join(location(id),name)).size>500);
}
for (const id of ['EdgeBridge','mono','dotnet','wasm-sdk']) {
  assert.ok(readdirSync(join(path,'../edgebridge-notices',id)).length);
}
const manifest = () => readFileSync(join(path,'manifest.json'),'utf8');
const before = manifest();
const info = JSON.parse(before);
assert.equal(info.packageVersion,version);
assert.equal(info.main,'KestrelDemo.Worker');
assert.equal(info.mode,'consumer');
assert.equal(info.loader.replacements,0);
assert.ok(!before.includes(dir));
assert.ok(reportFile, 'Missing SDK compatibility report');
const report = JSON.parse(readFileSync(reportFile,'utf8'));
assert.equal(report.schema,1);
assert.equal(report.symbols,false);
assert.equal(report.artifact.sha256,createHash('sha256').update(before).digest('hex'));
assert.equal(report.artifact.files,info.files.length);
assert.ok(report.analysis.contextTypes > 0);
assert.equal(report.capabilities.supplied,false);
assert.equal(report.diagnostics.supplied,false);
assert.doesNotMatch(JSON.stringify(report), /KestrelDemo|Fresh project|fresh packages|\.csproj/);
assert.deepEqual(readdirSync(path).sort(),['manifest.json','server']);
assert.ok(!info.assemblies.some(a=>a.startsWith('Inspector.')));
assert.ok(!info.files.some(f=>/compatibility|inspector|report/i.test(f.name)));
console.log('PASS',version,'redacted SDK report matches the exact Worker manifest');
const {pack} = await import(pathToFileURL(join(location('sdk'),'src','EdgeBridge.Sdk','pack.mjs')));
const repeat = (assembly=info.main) => pack(join(path,'../wwwroot/_framework'),'10.0.405','consumer',path,{
  assembly,packageVersion:version,
  runtime:join(location('runtime.mono'),'modules'),provider:join(location('cloudflare'),'modules')
});
assert.throws(()=>repeat('Wrong.Assembly'),/Wrong entry assembly/);
const sentinel = join(path,'server','mine.txt');
writeFileSync(sentinel,'keep');
assert.throws(()=>repeat(),/unmodified EdgeBridge bundle/);
assert.equal(readFileSync(sentinel,'utf8'),'keep');
rmSync(sentinel);
const entry = join(path,'server','index.js');
const bytes = readFileSync(entry);
writeFileSync(entry,'modified');
assert.throws(()=>repeat(),/unmodified EdgeBridge bundle/);
assert.equal(readFileSync(entry,'utf8'),'modified');
writeFileSync(entry,bytes);
assert.equal(manifest(),before);
console.log('PASS',version,'fresh consumer, notices, output preservation and wrong entry rejection');
