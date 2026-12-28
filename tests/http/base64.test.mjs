import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttpCodec } from '../../src/EdgeBridge.Cloudflare/http.mjs';

// Run the same byte and rejection corpus inside Node and both workerd modes.
async function exercise(createCodec) {
  function check(condition, message) { if (!condition) throw Error(message); }
  const codec = createCodec();
  const post = bytes => new Request('https://sample.invalid/', {method:'POST', body:bytes});
  const write = (body, method = 'GET') => codec.write({version:1, status:200, headers:{}, body}, method);
  function reject(body, method) {
    try { write(body, method); }
    catch (error) { check(error.status === 500, 'Wrong rejection'); return; }
    throw Error('Accepted invalid response of length ' + body.length);
  }

  for (const body of ['====', 'A', 'YQ', 'YQ===', 'AA==AA==', 'AAA!', '_w==', '-w==',
    'YR==', 'AB==', 'AAB=', '//9=', 'éééé', '\u0000AAA', 'Y Q =  =', 'AAAA    ', 'A\tA\nA\rA\f'])
    reject(body);
  reject('AA==    ', 'HEAD');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    if (i % 16) reject('A' + alphabet[i] + '==');
    if (i % 4) reject('AA' + alphabet[i] + '=');
  }

  const pattern = String.fromCharCode(...Array.from({length:256}, (_, i) => i));
  async function roundTrip(n) {
    const binary = pattern.repeat(Math.ceil(n / 256)).slice(0, n);
    const expected = btoa(binary);
    if (n <= 65536) {
      const request = await codec.read(post(Uint8Array.from(binary, c => c.charCodeAt(0))));
      check(request.body === expected, 'Request mismatch at ' + n);
    }
    const result = write(expected);
    const bytes = new Uint8Array(await result.arrayBuffer());
    check(bytes.length === n && bytes.every((v, i) => v === (i & 255)), 'Response mismatch at ' + n);
  }
  for (const n of [0,1,2,3,255,256,257,4096,8191,8192,8193,65535,65536,65537,262143,262144])
    await roundTrip(n);
  // One extra byte still fits the encoded-length gate. Four extra bytes do not.
  for (const n of [262145,262148]) reject(btoa('x'.repeat(n)));
  const tooBig = await codec.read(post(new Uint8Array(65537))).catch(e => e);
  check(tooBig.status === 413, 'Accepted oversized request');
  const abort = new AbortController();
  abort.abort();
  const canceled = await codec.read(post(new Uint8Array(65536)), abort.signal).catch(e => e);
  check(canceled === abort.signal.reason, 'Lost cancellation');
  await Promise.all([61440,65536,1,245760].map(roundTrip));
}

test('Base64 fallback preserves bytes, cancellation, canonical padding and bounds', async () => {
  const from = Uint8Array.fromBase64, to = Uint8Array.prototype.toBase64;
  try {
    if (from) Uint8Array.fromBase64 = undefined;
    if (to) Uint8Array.prototype.toBase64 = undefined;
    await exercise(createHttpCodec);
  } finally {
    if (from) Uint8Array.fromBase64 = from;
    if (to) Uint8Array.prototype.toBase64 = to;
  }
});

for (const node of [false, true]) {
  test('native Base64 in workerd, nodejs_compat=' + node,
    {skip:!process.env.WORKERD && 'Set WORKERD to the pinned binary'}, t => {
      const dir = mkdtempSync(join(tmpdir(), 'edgebridge-base64-'));
      t.after(() => rmSync(dir, {recursive:true, force:true}));
      copyFileSync(new URL('../../src/EdgeBridge.Cloudflare/http.mjs', import.meta.url), join(dir,'http.mjs'));
      copyFileSync(new URL('../../benchmarks/strings.mjs', import.meta.url), join(dir,'strings.mjs'));
      writeFileSync(join(dir,'probe.mjs'), `
        import {createHttpCodec} from './http.mjs';
        import strings from './strings.mjs';
        export default {async test() {
          await strings.test();
          let reads = 0, writes = 0;
          const from = Uint8Array.fromBase64, to = Uint8Array.prototype.toBase64;
          Uint8Array.fromBase64 = (...args) => { reads++; return from(...args); };
          Uint8Array.prototype.toBase64 = function() { writes++; return to.call(this); };
          await (${exercise})(createHttpCodec);
          if (!reads || !writes) throw Error('Native Base64 methods unused');
          Uint8Array.fromBase64 = undefined;
          Uint8Array.prototype.toBase64 = undefined;
          await (${exercise})(createHttpCodec);
        }};`);
      const flags = ['new_module_registry','enable_request_signal'];
      if (node) flags.push('nodejs_compat');
      writeFileSync(join(dir,'test.capnp'), `
        using W = import "/workerd/workerd.capnp";
        const config :W.Config = (services=[(name="test",worker=(compatibilityDate="2026-01-01",
          compatibilityFlags=${JSON.stringify(flags)}, modules=[
            (name="probe.mjs",esModule=embed "probe.mjs"), (name="strings.mjs",esModule=embed "strings.mjs"),
            (name="http.mjs",esModule=embed "http.mjs")]))]);`);
      const run = spawnSync(process.env.WORKERD, ['test','test.capnp'], {cwd:dir, timeout:30000, encoding:'utf8'});
      if (run.error) throw run.error;
      assert.equal(run.status, 0, run.stdout + run.stderr);
    });
}
