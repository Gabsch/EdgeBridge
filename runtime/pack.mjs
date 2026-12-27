import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
process.chdir(import.meta.dirname);
const input = "bin/Release/net10.0/publish/wwwroot/_framework/";
const output = "dist/server/";
const read = file => fs.readFileSync(input + file);
const hash = data => createHash('sha256').update(data).digest('hex');
fs.rmSync(output, {recursive:true,force:true});
fs.mkdirSync(output, {recursive:true});
const write = (name,data) => fs.writeFileSync(output+name,data);
let loader = read("dotnet.js").toString();
const config = JSON.parse(loader.split('/*json-start*/')[1].split('/*json-end*/')[0]);
const r = config.resources;
const wasm = read(r.wasmNative[0].name);
if (hash(wasm) !== "27d20b204f83228937660f3c9339246dccd5fedcd2ccdc807bba00ccd985bc18") throw Error("Unexpected Mono 10.0.16 binary");
if (!WebAssembly.Module.exports(new WebAssembly.Module(wasm)).some(x => x.name === 'mono_wasm_load_runtime')) throw Error('Expected the Mono runtime');
write('mono.wasm',wasm);
const assets = Object.fromEntries([...r.coreAssembly,...r.assembly].map(({name})=>[name,read(name).toString('base64')]));
const monoOnly = process.env.MONO_ONLY === '1';
const hasAspNet = Object.keys(assets).some(name => name.startsWith('Microsoft.AspNetCore.'));
if (hasAspNet === monoOnly) throw Error('Unexpected ASP.NET Core resources for the selected build mode');
write('assemblies.js', 'export default '+JSON.stringify(assets)+';\n');
function replaceOne(old,sub) {
 const result=loader.split(old);
 if(result.length!==2) throw Error('Unrecognized .NET loader layout: '+old);
 loader=result.join(sub);
}
// The stock browser loader compiles raw bytes. Workers supply a module.
const start = loader.indexOf('const t=await e.pendingDownloadInternal.response,o=t.headers');
const end = loader.indexOf('e.pendingDownloadInternal=null', start);
if (start<0 || end<0 || !loader.slice(start,end).includes('WebAssembly.compileStreaming')) throw Error('Unrecognized wasm loader');
replaceOne(loader.slice(start,end),'const n=compiledMono;');
replaceOne('import(/*! webpackIgnore: true */e.resolvedUrl)','import("./runtime.js")');
replaceOne('import(/*! webpackIgnore: true */t.resolvedUrl)','import("./native.js")');
const normalize = src=>"const process = undefined;\n"+src.replaceAll('import.meta.url','"https://edgebridge.invalid/loader.js"');
write("loader.js",'import compiledMono from "./mono.wasm";\n'+normalize(loader));
write("runtime.js", normalize(read(r.jsModuleRuntime[0].name).toString()));
write("native.js", normalize(read(r.jsModuleNative[0].name).toString()));
write("index.js",fs.readFileSync("worker.mjs"));
write("page.js",fs.readFileSync("page.mjs"));
const files = ['index.js','page.js','mono.wasm','loader.js','native.js','runtime.js','assemblies.js'];
const manifest=files.map(name=>{const bytes=fs.readFileSync(output+name);return {name, bytes:bytes.length,gzip:gzipSync(bytes).length,sha256:hash(bytes)}});
const modules=files.map(n=>'(name = "'+n+'", '+(n.endsWith('.wasm')?'wasm':'esModule')+' = embed "'+output+n+'")').join(',\n');
fs.writeFileSync("test.capnp", `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
 services = [
   (name = "lab", worker = (compatibilityDate = "2026-01-01", modules = [${modules}])),
   (name = "runner", worker = (compatibilityDate = "2026-01-01",
     modules = [(name = "run.js", esModule = embed "test.mjs")],
     bindings = [(name = "LAB", service = "lab"), (name = "MODE", text = "${monoOnly ? 'mono' : 'aspnet'}")]))
 ]);
`);
const summary = {native:r.wasmNative[0].name,assemblies:Object.keys(assets),raw:manifest.reduce((a,b)=>a+b.bytes,0),gzipSum:manifest.reduce((a,b)=>a+b.gzip,0),files:manifest};
fs.writeFileSync("manifest.json",JSON.stringify(summary,null,2)+'\n');
console.log(summary.raw,summary.gzipSum,summary.native);
