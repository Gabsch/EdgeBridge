import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { validate } from '../../src/EdgeBridge.Sdk/validate.mjs';

const root = process.env.PUBLISHED_FRAMEWORK;
if (!root) throw Error('Set PUBLISHED_FRAMEWORK to the published _framework directory');
const read = name => readFileSync(join(root, name));
const check = (reader = read) => validate(reader, '10.0.405');
const replace = (predicate, change) => name => predicate(name) ? change(read(name)) : read(name);
const loader = name => name === 'dotnet.js';
const damage = bytes => Buffer.concat([bytes, Buffer.from('!')]);

test('stock published application', () => assert.equal(check(), 'MonoLab'));
test('unsupported SDK', () => assert.throws(() => validate(read, '10.0.0'), /Unexpected dotnet version/));
test('changed loader outside boot data', () =>
  assert.throws(() => check(replace(loader, damage)), /loader changed/));
test('duplicate loader marker', () => {
  const alter = b => b.toString() + '/*json-start*/';
  assert.throws(() => check(replace(loader, alter)), /Expected one loader marker/);
});
test('wrong native runtime', () => assert.throws(
  () => check(replace(n => /^dotnet\.native\..*\.wasm$/.test(n), damage)), /wasmNative does not match/));
test('changed JavaScript module', () => assert.throws(
  () => check(replace(n => /^dotnet\.runtime\..*\.js$/.test(n), damage)), /jsModuleRuntime does not match/));
test('missing entry assembly', () => {
  const missing = () => { throw Error('absent'); };
  assert.throws(() => check(replace(n => n.startsWith('MonoLab.'), missing)), /Missing SDK resource MonoLab/);
});
test('altered WebCIL payload', () => assert.throws(
  () => check(replace(n => n.startsWith('MonoLab.'), damage)), /WebCIL digest mismatch/));
