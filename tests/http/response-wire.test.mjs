// Node's Response ignores encodeBody and fetch() transparently decompresses.
// Read the bytes from a real workerd listener before any client decoding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { gzipSync, gunzipSync } from 'node:zlib';

const message = Buffer.from(JSON.stringify({message:'EdgeBridge '.repeat(350)}));
const compressed = gzipSync(message);
const cookies = ['a=1; Expires=Wed, 21 Oct 2037 07:28:00 GMT', 'b=2; Path=/'];

for (const node of [false, true]) {
  test('workerd preserves encoded bytes and response headers on HTTP and service bindings, nodejs_compat=' + node,
    {skip:!process.env.WORKERD && 'Set WORKERD to the pinned binary'}, async t => {
      const dir = mkdtempSync(join(tmpdir(), 'edgebridge-response-'));
      t.after(() => rmSync(dir, {recursive:true, force:true}));
      copyFileSync(new URL('../../src/EdgeBridge.Cloudflare/http.mjs', import.meta.url), join(dir,'http.mjs'));
      writeFileSync(join(dir,'entry.mjs'), `
        import {createHttpCodec, HttpError} from './http.mjs';
        const codec = createHttpCodec();
        export default {async fetch(request, env) {
          const path = new URL(request.url).pathname;
          if (path === '/forward') return env.CODEC.fetch('https://codec.invalid/declared');
          if (path.startsWith('/binding/')) {
            const reply = await env.CODEC.fetch('https://codec.invalid' + path.slice('/binding'.length));
            const h = reply.headers;
            return Response.json({
              status:reply.status, text:await reply.text(),
              length:h.get('content-length'), encoding:h.get('content-encoding'),
              cookies:h.getSetCookie(), connection:h.get('connection'),
              secret:h.get('x-secret'), visible:h.get('x-public')
            });
          }
          const headers = {'Content-Encoding':['gzip'], 'Content-Type':['application/json'],
            'Set-Cookie':${JSON.stringify(cookies)}};
          if (path === '/declared') {
            headers['Content-Length'] = ['${compressed.length}'];
            headers['X-Secret'] = ['hidden'];
            headers.Connection = ['keep-alive, x-SECRET'];
            headers['X-Public'] = ['visible'];
          }
          if (path === '/conflict') headers.Connection = ['keep-alive, CONTENT-encoding'];
          if (path === '/mismatch') headers['Content-Length'] = ['${compressed.length + 1}'];
          try {
            return codec.write({version:1, status:200, headers, body:'${compressed.toString('base64')}'}, 'GET');
          } catch (error) {
            if (!(error instanceof HttpError)) throw error;
            return new Response(null, {status:error.status});
          }
        }};`);
      const flags = ['new_module_registry','enable_request_signal'];
      if (node) flags.push('nodejs_compat');
      const worker = `compatibilityDate="2026-01-01", compatibilityFlags=${JSON.stringify(flags)}, modules=[
        (name="entry.mjs",esModule=embed "entry.mjs"), (name="http.mjs",esModule=embed "http.mjs")]`;
      writeFileSync(join(dir,'response.capnp'), `
        using W = import "/workerd/workerd.capnp";
        const config :W.Config = (
          services=[(name="app",worker=(${worker},bindings=[(name="CODEC",service="codec")])),
            (name="codec",worker=(${worker}))],
          sockets=[(name="http",address="127.0.0.1:0",http=(),service="app")]);`);
      const child = spawn(process.env.WORKERD,['serve','--control-fd=3','response.capnp'],
        {cwd:dir, stdio:['ignore','inherit','inherit','pipe'], timeout:30000, killSignal:'SIGKILL'});
      const exit = once(child,'close');
      try {
        const reader = createInterface({input:child.stdio[3]});
        const [line] = await Promise.race([once(reader,'line'), exit.then(() => { throw Error('No HTTP listener'); })]);
        const {port} = JSON.parse(line);
        for (const path of ['/inferred','/declared','/forward']) {
          const req = get({host:'127.0.0.1', port, path, agent:false,
            headers:{'Accept-Encoding':'gzip'}, signal:AbortSignal.timeout(5000)});
          const [res] = await once(req,'response');
          const chunks = [];
          for await (const chunk of res) chunks.push(chunk);
          const raw = Buffer.concat(chunks);
          assert.equal(res.statusCode,200);
          assert.equal(res.headers['content-encoding'],'gzip');
          assert.deepEqual(res.headers['set-cookie'],cookies);
          assert.deepEqual(raw,compressed);
          assert.deepEqual(gunzipSync(raw),message);
          if (path !== '/inferred') {
            assert.equal(res.headers['content-length'],String(compressed.length));
            assert.equal(res.headers['x-secret'],undefined);
            assert.equal(res.headers['x-public'],'visible');
          }
        }

        async function binding(path) {
          const result = await fetch('http://127.0.0.1:' + port + '/binding/' + path,
            {signal:AbortSignal.timeout(5000)});
          assert.equal(result.status,200);
          return result.json();
        }
        // Reading the binding decodes gzip. Its headers still describe the encoded representation.
        assert.deepEqual(await binding('declared'), {
          status:200, text:message.toString(), length:String(compressed.length), encoding:'gzip', cookies,
          connection:null, secret:null, visible:'visible'
        });
        for (const path of ['mismatch', 'conflict']) {
          const rejected = await binding(path);
          assert.equal(rejected.status,500);
          assert.equal(rejected.text,'');
          assert.deepEqual(rejected.cookies,[]);
          assert.equal(rejected.encoding,null);
        }
      } finally {
        child.kill();
        await exit;
      }
    });
}
