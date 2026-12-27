// Run from runtime/ after run.sh. Leave the working deployment files untouched.
import { readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'edgebridge-'));
try {
  for(const name of ['test.mjs','test.capnp','dist/server']) {
    cpSync(name,join(dir,name),{recursive:true});
  }
  const file=join(dir,'dist/server/assemblies.js');
  const js=readFileSync(file,'utf8');
  const table=JSON.parse(js.slice(js.indexOf('{'),js.lastIndexOf('}')+1));
  const names=Object.keys(table).filter(n=>n.startsWith('MonoLab.'));
  assert.equal(names.length,1);
  delete table[names[0]];
  writeFileSync(file,'export default '+JSON.stringify(table)+';\n');
  const proc=spawnSync(process.env.WORKERD??'workerd',['test','test.capnp'],
    {cwd:dir,encoding:'utf8',timeout:60000});
  if(proc.error) throw proc.error;
  const output=proc.stdout+proc.stderr;
  assert.ok(proc.status!==null && proc.status!==0,'Expected workerd to fail');
  assert.ok(output.includes('Unrecognized boot asset assembly '+names[0]),'Wrong failure mode: '+output.slice(0,350));
  assert.ok(output.includes('HTTP 500'),'Expected HTTP 500');
  console.log('Negative control passed: missing '+names[0]+' caused HTTP 500.');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
