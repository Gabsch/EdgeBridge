import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

// Use the SDK's mono fixture output, never a deployment. Leave the observed
// loader and runtime untouched. Instrument only our resource loader.
const source=join(process.argv[2],'server');
const dir=mkdtempSync(join(tmpdir(),'loader-'));
try {
  const modules=['index.js',...readdirSync(source).filter(file=>file!=='index.js')].map(file=>{
    assert.match(file,/^[\w.\-]+$/);
    copyFileSync(join(source,file), join(dir,file));
    return '(name="'+file+'", '+(file.endsWith('.wasm')?'wasm':'esModule')+'=embed "'+file+'")';
  });
  const original=readFileSync(join(dir,'load.mjs'),'utf8');
  assert.match(original,/\.withResourceLoader/);
  const marker="if (!Object.hasOwn(assemblies, name))";
  assert.ok(original.includes(marker));
  for (const compat of [false,true]) for (const retry of ['default','off']) for (const absent of [false,true]) {
    const loader=original.replace('.withResourceLoader',
      (retry==='off'?'.withConfig({enableDownloadRetry:false})':'')+'.withResourceLoader').replace(marker,
      "if(name.startsWith('MonoLab.')){console.log('PROBE_REQUEST');"+
      (absent?"throw Error('PROBE_ABSENT');":"")+"} "+marker);
    writeFileSync(join(dir,'load.mjs'),loader);
    const flags=['new_module_registry',...(compat?['nodejs_compat']:[])];
    writeFileSync(join(dir,'test.capnp'),'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=[(name="test",worker=(compatibilityDate="2026-01-01",compatibilityFlags='+JSON.stringify(flags)+',modules=['+modules.join(',')+'],bindings=[(name="MODE",text="mono"),(name="DECODER",text="native")]))]);');
    const result=spawnSync(process.env.WORKERD??'workerd',['test','test.capnp'],{cwd:dir,timeout:30000,encoding:'utf8'});
    if (result.error) throw result.error;
    const logs=result.stdout+'\n'+result.stderr;
    const calls=(logs.match(/^PROBE_REQUEST$/gm)??[]).length;
    assert.equal(calls,1,'Expected one call to the immutable entry assembly loader');
    assert.notEqual(result.status,null);
    if(absent) assert.ok(result.status!==0 && logs.includes('PROBE_ABSENT') && !logs.includes('SDK_LOADER_PASS='),logs.slice(-400));
    else assert.ok(result.status===0 && logs.includes('SDK_LOADER_PASS=mono'),logs.slice(-400));
    console.log(JSON.stringify({compat,retry,absent,calls,boot:result.status===0}));
  }
} finally {rmSync(dir,{recursive:true,force:true});}
