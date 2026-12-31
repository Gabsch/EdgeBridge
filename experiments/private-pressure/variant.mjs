// Derive a separate diagnostic from a locally rehearsed, unchanged stage.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
const [mode,base,out]=process.argv.slice(2);
const instrumented=['inline','loopback'].includes(mode);
assert.ok(instrumented||mode==='single'||mode==='paced','variant.mjs single|paced|inline|loopback BASE NEW_DIRECTORY');
const sha=data=>createHash('sha256').update(data).digest('hex');
const original=JSON.parse(readFileSync(join(base,'build.json')));
const variant=structuredClone(original);
const local=JSON.parse(readFileSync(join(base,'local.json')));
assert.deepEqual(local.map(r=>[r.compat,r.outcome]),[[false,'PASS'],[true,'PASS']]);
const suffix=randomBytes(6).toString('hex');
const name=role=>'edgebridge-pressure-'+role+'-'+suffix;
mkdirSync(out,{mode:0o700});
for(const role of ['dependency','app','caller']) {
  const folder=join(out,role);
  mkdirSync(folder);
  mkdirSync(join(folder,'server'));
  const config=JSON.parse(readFileSync(join(base,role,'wrangler.json')));
  assert.equal(config.workers_dev,false);
  assert.equal(config.preview_urls,false);
  config.name=name(role);
  for (const binding of config.services) binding.service=name(role==='app'?'dependency':'app');
  const files=variant.modules[role]={};
  function add(file,data) {
    assert.match(file,/^[a-zA-Z0-9._-]+$/);
    files[file]=sha(data);
    writeFileSync(join(folder,'server',file),data,{flag:'wx'});
  }
  function copy(src,file) {
    assert.match(file,/^[a-zA-Z0-9._-]+$/);
    const data=readFileSync(join(base,src,'server',file));
    assert.equal(sha(data),original.modules[src][file]);
    if (mode==='paced' && src==='caller' && file==='index.mjs') {
      const entry=data.toString('utf8');
      assert.equal(entry.split('./wave.mjs').length,2);
      add(file,entry.replace('./wave.mjs','./paced.mjs'));
    } else add(file,data);
  }
  for(const file of Object.keys(original.modules[role])) {
    if (mode==='paced' || role!=='caller' || file==='index.mjs') copy(role,file);
  }
  if(mode!=='paced' && role==='app') {
    config.main='server/single.mjs';
    for (const file of ['wave.mjs','check.mjs']) copy('caller',file);
    if (instrumented) {
      for (const file of ['contexts.mjs','trace.mjs']) add(file,readFileSync(new URL(file,import.meta.url)));
      add('single.mjs',"export {Probe} from './contexts.mjs';\nimport {measure} from './contexts.mjs';\n"+
        "export default {fetch(r,env,ctx){return measure(r,env,ctx,'"+mode+"');}};\n");
    } else add('single.mjs',readFileSync(new URL('single.mjs',import.meta.url)));
  }
  if(role==='caller') {
    if(mode!=='paced') add('wave.mjs',readFileSync(new URL('single-call.mjs',import.meta.url)));
    else add('paced.mjs',readFileSync(new URL('paced.mjs',import.meta.url)));
  }
  writeFileSync(join(folder,'wrangler.json'),JSON.stringify(config,null,2)+'\n');
}
writeFileSync(join(out,'build.json'),JSON.stringify(variant,null,2)+'\n');
