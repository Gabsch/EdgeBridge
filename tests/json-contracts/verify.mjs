import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {managed} from '../../experiments/bound-state/consumer.mjs';
import {gatewayConfig} from '../../experiments/shared-state/harness.mjs';

// Fixed UTF-8 output oracles. Parsing and re-encoding would hide escaping and omission changes.
const accepted = [
  ['{"Degrees":0}', '{"Degrees":0}'],
  ['{"Degrees":1,"Override":null}', '{"Degrees":1}'],
  ['{"Override":{"Note":null,"Advisory":null,"Unit":"C"},"Degrees":2}',
   '{"Degrees":2,"Override":{"Unit":"C","Advisory":null}}'],
  ['{"Degrees":-3,"Override":{"Unit":"°C","Advisory":"雪","Note":"A & B"}}',
   String.raw`{"Degrees":-3,"Override":{"Unit":"\u00B0C","Advisory":"\u96EA","Note":"A \u0026 B"}}`]
];
const rejected = {
  malformed: '{"Degrees":', trailing: '{"Degrees":1}{}', rootNull: 'null', wrongShape: '[]',
  missing: '{}', wrongCase: '{"degrees":2}', wrongType: '{"Degrees":"2"}',
  duplicate: '{"Degrees":1,"Degrees":2}', unknown: '{"Degrees":1,"Extra":0}',
  nestedDuplicate: '{"Degrees":3,"Override":{"Unit":"C","Unit":"F","Advisory":null}}',
  nestedMissing: '{"Degrees":3,"Override":{"Unit":"C"}}',
  nestedUnknown: '{"Degrees":3,"Override":{"Unit":"C","Advisory":null,"Extra":1}}',
  nestedNull: '{"Degrees":3,"Override":{"Unit":null,"Advisory":null}}'
};

async function verify(port, label) {
  async function check(name, body, status, expected) {
    const url = 'http://127.0.0.1:' + port + (body === undefined ? '/order' : '/forecast');
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST', body,
      headers: {'accept-encoding':'identity', 'content-type':'application/json'},
      redirect:'error', signal:AbortSignal.timeout(15000)
    });
    const data = Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, status, label + ' ' + name);
    if (status === 200 && body !== undefined) assert.equal(response.headers.get('content-type'), 'application/json');
    assert.deepEqual(data, Buffer.from(expected), label + ' ' + name);
  }
  const order = () => check('order', undefined, 200, 'WriteFirst missing Settings metadata');
  await order();
  for (const [input, output] of accepted) await check('forecast', input, 200, output);
  for (const [name, input] of Object.entries(rejected)) await check(name, input, 400, 'invalid forecast');
  await order();
  console.log('PASS JSON contracts', label, accepted.length, 'accepted,',
    Object.keys(rejected).length, 'rejected, order controls before and after');
}

async function native() {
  const child = spawn('dotnet', ['app/Kestrel/bin/Release/net10.0/Kestrel.dll', '--urls', 'http://127.0.0.1:0'],
    {timeout: 60000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'inherit']});
  const done = once(child, 'close');
  try {
    for await (const line of createInterface({input: child.stdout})) {
      const match = /Now listening on: http:\/\/127\.0\.0\.1:(\d+)/.exec(line);
      if (match) return await verify(Number(match[1]), 'Kestrel');
    }
    assert.fail('No Kestrel listener');
  } finally { child.kill(); await done; }
}

await native();
for (const node of [false, true]) {
  const service = await managed(gatewayConfig({}), node);
  try { await verify(service.port, node ? 'workerd+node' : 'workerd'); }
  finally { await service.stop(); }
}
