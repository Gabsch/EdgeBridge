// Verify a disposable build without editing the archived fixtures or their pins.
import {fileURLToPath} from 'node:url';
import {readFileSync as file,writeFileSync as write,cpSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {signature} from './export47/binding/plan.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const hash=v=>createHash('sha256').update(v).digest('hex');
const read=p=>JSON.parse(file(p,'utf8'));

// This specific WebCIL build has one GUID in its managed metadata heap.
// Read the heap independently of the HTTP response. Reject other layouts.
export function assemblyId(server){
 const text=file(join(server,'assemblies.js'),'utf8');
 const data=JSON.parse(text.slice(text.indexOf('export default ')+15).trim().replace(/;$/,''));
 const names=Object.keys(data).filter(n=>/^RelayCheck\.Worker\.[\w-]+\.wasm$/.test(n));
 assert.equal(names.length,1);
 const b=Buffer.from(data[names[0]],'base64');
 const start=b.indexOf('BSJB');
 const guid=b.indexOf('#GUID\0',start);
 assert(start>=0&&guid>start+8&&guid<start+256);
 assert.equal(b.readUInt32LE(guid-4),16);
 const offset=start+b.readUInt32LE(guid-8);
 assert(offset>guid&&offset+16<=b.length);
 const h=b.subarray(offset,offset+16);
 const hex=(at,n)=>Buffer.from(h.subarray(at,at+n)).reverse().toString('hex');
 return [hex(0,4),hex(4,2),hex(6,2),h.toString('hex',8,10),h.toString('hex',10)].join('-');
}

function bind(path,from,to){
 const text=file(path,'utf8');
 assert.equal(text.split(from).length,2);
 write(path,text.replace(from,to));
}
function fresh(build,temp){
 const folder=join(build,'bundle');
 const server=join(folder,'server');
 const manifest=read(join(folder,'manifest.json'));
 assert.equal(manifest.main,'RelayCheck.Worker');
 assert.equal(manifest.entry,'index.js');
 assert.equal(manifest.version,'SDK 10.0.405 / Mono 10.0.16');
 assert.equal(manifest.packageVersion,'0.4.0-alpha.2');
 const digests={};
 for(const {name,bytes,sha256} of manifest.files){
   assert.match(name,/^[a-zA-Z0-9._-]+$/);
   assert(!Object.hasOwn(digests,name));
   const b=file(join(server,name));
   assert.equal(b.length,bytes);
   assert.equal(hash(b),sha256);
   digests[name]=sha256;
 }
 const old=read(join(root,'export47/local.json')).digests;
 assert.deepEqual(Object.keys(digests).sort(),Object.keys(old).sort());
 const identity=assemblyId(server);
 const result={identity,digests};
 for(const [name,source,verify] of [['export47','binding/plan.mjs','check.mjs'],['pressure47','scenario.mjs','verify.mjs']]){
   const cwd=join(temp,name);
   cpSync(join(root,name),cwd,{recursive:true});
   bind(join(cwd,source),signature,identity);
   bind(join(cwd,verify),hash(JSON.stringify(old)),hash(JSON.stringify(digests)));
   const trace=execFileSync(process.execPath,['run.mjs',build],{cwd,maxBuffer:4<<20});
   assert.deepEqual(JSON.parse(trace).digests,digests);
   write(join(cwd,'fresh.json'),trace);
   execFileSync(process.execPath,[verify,'fresh.json'],{cwd});
   result[name]=JSON.parse(trace);
 }
 console.log(JSON.stringify(result,null,2));
}
if(import.meta.main){
 assert.equal(process.argv.length,3,'Pass the build directory containing bundle/');
 const temp=mkdtempSync(join(tmpdir(),'relay-fresh-'));
 try{fresh(resolve(process.argv[2]),temp)}
 finally{rmSync(temp,{recursive:true,force:true})}
}
