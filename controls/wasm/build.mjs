import { mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
process.chdir(import.meta.dirname);
// (module (func (export "calc") (param i32) (result i32)
//   local.get 0 i32.const 7 i32.mul i32.const 11 i32.add))
const bytes = Buffer.from('0061736d0100000001060160017f017f030201000708010463616c6300000a0c010a00200041076c410b6a0b','hex');
const mod = new WebAssembly.Module(bytes);
const wasm = new WebAssembly.Instance(mod);
for (const n of [0,13,31,53,999999]) assert.equal(wasm.exports.calc(n), n*7+11);
mkdirSync("dist/server",{recursive:true});
writeFileSync("dist/server/probe.wasm", bytes);
copyFileSync("index.js","dist/server/index.js");
