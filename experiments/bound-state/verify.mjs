import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { managed, call } from './consumer.mjs';
import { startAuthority, gatewayConfig } from '../shared-state/harness.mjs';

const token = randomBytes(32).toString('hex');
const directory = 'store';
const live = [];
let stage = 'provision';
async function launch(promise) {
  const instance = await promise;
  live.push(instance);
  return instance;
}

async function expect(instance, path, status, headers = {}) {
  const method = path === '/record' ? 'GET' : path === '/permit' ? 'POST' : 'PUT';
  const reply = await call(instance, path, method, headers);
  assert.equal(reply.status, status);
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.ok(!JSON.stringify(reply).includes(token));
  return reply.text;
}

try {
  const store = await launch(startAuthority({directory, tokens:[token]}));
  const options = {port:store.port, token};
  const first = await launch(managed(gatewayConfig(options)));
  const peer = await launch(managed(gatewayConfig(options), true));
  stage = 'read absent';
  for (const app of [first,peer]) await expect(app,'/record',404);
  stage = 'write and cross-process read';
  const initial = JSON.parse(await expect(first,'/record/0/first',200));
  assert.equal(initial.value,'first');
  assert.ok(initial.version > 0);
  assert.deepEqual(JSON.parse(await expect(peer,'/record',200,
    {'x-state-tenant':'other', authorization:'Bearer fake'})), initial);

  stage = 'race';
  const race = await Promise.all([first,peer].map((app,i)=>
    call(app,'/record/' + initial.version + '/writer' + i,'PUT')));
  assert.deepEqual(race.map(r => r.status).sort(),[200,409]);
  const winner = race.findIndex(r=>r.status === 200);
  const updated = JSON.parse(race[winner].text);
  assert.equal(updated.value,'writer' + winner);
  assert.ok(updated.version > initial.version);
  for (const app of [first,peer]) assert.deepEqual(JSON.parse(await expect(app,'/record',200)),updated);
  stage = 'quota';
  const permits = await Promise.all(Array.from({length:8},(_,i) => call(i%2 ? first : peer,'/permit','POST')));
  assert.deepEqual(permits.map(r=>r.status).sort(),[200,200,200,200,200,429,429,429]);

  stage = 'outage';
  await store.stop();
  await expect(first,'/record',503);
  await expect(peer,'/permit',503);
  stage = 'restart';
  await launch(startAuthority({directory, tokens:[token], port:store.port}));
  assert.deepEqual(JSON.parse(await expect(first,'/record',200)), updated);
  await expect(peer,'/record/' + initial.version + '/stale',409);
  stage = 'invalid credential';
  const unauthorized = await launch(managed(gatewayConfig({...options, token:randomBytes(32).toString('hex')})));
  await expect(unauthorized,'/record',503);
  await expect(unauthorized,'/record/0/test',503);
  assert.deepEqual(JSON.parse(await expect(peer,'/record',200)), updated);
  console.log(JSON.stringify({ managed:['workerd','workerd+node'], absent:404, crossRead:true,
    writers:[200,409], permits:5, limited:3, outage:503, restart:true, stale:409, invalidBinding:503 }));
} catch (error) {
  const code = error?.actual;
  console.error('Managed state check failed at ' + stage +
    (Number.isSafeInteger(code) ? ' (' + code + ')' : ''));
  process.exitCode = 1;
} finally {
  for (const worker of live.reverse()) await worker.stop();
}
