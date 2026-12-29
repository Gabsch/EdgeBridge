import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
const [out,revision]=process.argv.slice(2);
const src='app/Worker/bin/Release/net10.0/publish/edgebridge';
const manifest=JSON.parse(readFileSync(join(src,'manifest.json')));
assert.equal(manifest.entry,'index.js');
assert.equal(manifest.main,'PressureCheck.Worker');
assert.equal(manifest.files.length,15);
const sha=data=>createHash('sha256').update(data).digest('hex');
const suffix=randomBytes(6).toString('hex');
const name=role=>'edgebridge-pressure-'+role+'-'+suffix;
assert.match(revision,/^[0-9a-f]{40}$/);
const record={revision,sdk:manifest.version,packageVersion:manifest.packageVersion,date:manifest.compatibilityDate,
  consumer:sha(readFileSync(new URL('Program.cs',import.meta.url))),modules:{},flags:{}};
for (const role of ['dependency','app','caller']) {
  const dest=join(out,role);
  mkdirSync(dest);
  mkdirSync(join(dest,'server'));
  const files=record.modules[role]={};
  const add=(filename,data)=>{
    assert.match(filename,/^[A-Za-z0-9._-]+$/);
    writeFileSync(join(dest,'server',filename),data,{flag:'wx'});
    files[filename]=sha(data);
  };
  if(role==='app') for (const {name,bytes,sha256} of manifest.files) {
    const data=readFileSync(join(src,'server',name));
    assert.equal(data.length,bytes);
    assert.equal(sha(data),sha256);
    add(name,data);
  }
  const main=role==='app'?'front.mjs':'index.mjs';
  const module=role==='app'?'front':role;
  add(main,readFileSync(new URL(module+'.mjs',import.meta.url)));
  if (role==='caller') for(const file of ['wave.mjs','check.mjs']) add(file,readFileSync(new URL(file,import.meta.url)));
  const services=role==='app'?[{binding:'HTTP_ORIGIN',service:name('dependency')}]:
    role==='caller'?[{binding:'APP',service:name('app')}]:[];
  const flags=record.flags[role]=role==='app'?manifest.compatibilityFlags:['enable_request_signal'];
  const config={name:name(role),main:'server/'+main,compatibility_date:record.date,compatibility_flags:flags,
    services,no_bundle:true,workers_dev:false,preview_urls:false};
  writeFileSync(join(dest,'wrangler.json'),JSON.stringify(config,null,2)+'\n',{flag:'wx'});
}
writeFileSync(join(out,'build.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx'});
