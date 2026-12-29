// One listener per disposable SDK consumer. Only its explicit HTTP_ORIGIN
// service binding may reach the gateway. The gateway holds the credential.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { startWorker } from '../shared-state/harness.mjs';

export const bundle = 'app/Worker/bin/Release/net10.0/publish/edgebridge';
export function managed(gateway, node = false, front) {
  const manifest = JSON.parse(readFileSync(bundle + '/manifest.json','utf8'));
  const modules = manifest.files.map(({name}) => {
    assert.match(name, /^[A-Za-z0-9._-]+$/);
    const kind = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return '(name="' + name + '",' + kind + '=embed "' + bundle + '/server/' + name + '")';
  });
  // An optional in-memory test entry can wrap the published Worker.
  if (front !== undefined) {
    assert.equal(typeof front, 'string');
    modules.unshift('(name="front.mjs",esModule=' + JSON.stringify(front) + ')');
  }
  const flags = new Set(manifest.compatibilityFlags);
  if (node) flags.add('nodejs_compat');
  const settings = 'compatibilityDate="' + manifest.compatibilityDate + '",compatibilityFlags=' +
    JSON.stringify([...flags]);
  const deny = 'export default {fetch(){return new Response(null,{status:502})}}';
  return startWorker('using W = import "/workerd/workerd.capnp";\n' +
    'const config :W.Config = (services=[' + gateway + ',' +
    '(name="blocked",worker=(' + settings + ',modules=[(name="deny.mjs",esModule=' + JSON.stringify(deny) + ')])),' +
    '(name="app",worker=(' + settings + ',globalOutbound="blocked",' +
    'bindings=[(name="HTTP_ORIGIN",service="gateway")],modules=[' + modules.join(',') + ']))],' +
    'sockets=[(name="app",address="127.0.0.1:0",http=(),service="app")]);');
}

export function call({port}, path, method = 'GET', headers = {}, body = '') {
  return new Promise((resolve, reject) => {
    const req = request({ host:'127.0.0.1', port, path, method, headers:{host:'sample.invalid', ...headers},
      signal:AbortSignal.timeout(20000), agent:false }, res => {
      const blocks = [];
      res.on('data', bytes => blocks.push(bytes));
      res.on('error', reject);
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, text:Buffer.concat(blocks).toString()}));
    });
    req.on('error', reject);
    req.end(body);
  });
}
