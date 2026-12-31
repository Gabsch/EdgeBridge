import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {read as readExport,check} from './export47/check.mjs';
import {check as checkPressure} from './pressure47/verify.mjs';
import {readFileSync} from 'node:fs';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const fixture=readExport();
check(fixture);
const pressure=JSON.parse(readFileSync('pressure47/local.json'));
checkPressure(pressure);
assert.deepEqual(fixture.digests,pressure.digests);
console.log('Verified local export and pressure controls on both compatibility modes.');
await import('./hosted/check.mjs');
const tests=['export47/check.test.mjs','pressure47/verify.test.mjs','hosted/analyze.test.mjs'];
execFileSync(process.execPath,['--test','--test-reporter=spec',...tests],{stdio:'inherit'});
execFileSync('python3',['hosted/independent.py'],{stdio:'inherit'});
