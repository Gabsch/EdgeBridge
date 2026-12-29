export const challenges = ['Edge37', 'Worker92'];
const positive = value => Number.isSafeInteger(value) && value > 0;
const validId = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) &&
  id !== '00000000-0000-0000-0000-000000000000';

function check(ok, message) {
  if (!ok) throw new Error(message);
}

// Return only known synthetic fields. Do not copy URLs, credentials or other capture metadata.
export function verifyPair(pair, expectedId, singleIsolate = false) {
  check(validId(expectedId), 'Missing or invalid local assembly ID');
  check(Array.isArray(pair) && pair.length === 2, 'Expected exactly two captures');
  const results = challenges.map((input, i) => {
    const { status, body } = pair[i] ?? {};
    const route = body?.route;
    const output = [...input].reverse().join('').toUpperCase();
    const asyncOutput = '7' + output;
    check(status === 200 && route?.status === 200, 'Expected HTTP and ASP.NET status 200 for ' + input);
    check(body.assemblyId === expectedId, 'Assembly ID differs from the local replay');
    check(body.framework === '.NET 10.0.16' && body.rid === 'browser-wasm' && body.architecture === 'Wasm', 'Runtime mismatch');
    check(body.input === input && route.input === input, 'Wrong challenge or capture order');
    check(body.output === output && body.asyncOutput === asyncOutput && route.output === asyncOutput, 'Incorrect managed output');
    check(positive(body.seq) && positive(route.scope) && route.disposals === 1, 'Invalid sequence, scope or disposal count');
    return { status, body: {
      framework: body.framework, rid: body.rid, architecture: body.architecture, assemblyId: expectedId,
      input, seq: body.seq, output, asyncOutput,
      route: { input, output: asyncOutput, status: route.status, scope: route.scope, disposals: route.disposals }
    }};
  });
  // workerd's one local isolate shares counters. Two remote requests may land in different isolates.
  if (singleIsolate) {
    check(results[0].body.route.scope !== results[1].body.route.scope, 'Repeated local scope');
    check(results[0].body.seq !== results[1].body.seq, 'Repeated local sequence');
  }
  return results;
}

// Service-binding helpers for an existing authenticated test handler.
// No public fetch handler, forwarded headers, variable destinations or caller input.
export async function capturePair(env, expectedId) {
  const pair = [];
  for (const q of challenges) {
    const reply = await env.LAB.fetch('https://probe.invalid/verify?q=' + q);
    pair.push({status:reply.status, body:await json(reply)});
  }
  return verifyPair(pair, expectedId);
}

async function json(response) {
  if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? ''))
    throw Error('Expected JSON, got HTTP ' + response.status);
  return response.json();
}

export async function checkOrders(env) {
  const base = 'https://sample.invalid/api/';
  const empty = await env.ORDERS.fetch(base + 'reverse/valid', {method:'POST', body:new Uint8Array()});
  if (empty.status !== 405 || empty.headers.get('allow') !== 'GET' || (await empty.arrayBuffer()).byteLength)
    throw Error('Empty POST mismatch');
  const statuses = [empty.status];
  const ids = new Set();
  for (const [product, quantity, expected] of [
    ['Edge37', 2, 201], ['Edge37', 3, 409], ['Offline8', 1, 502], ['Edge37', 1, 201]
  ]) {
    const reply = await env.ORDERS.fetch(base + 'orders', {method:'POST',
      headers:{'content-type':'application/json'}, body:JSON.stringify({product, quantity})});
    if (reply.status !== expected) throw Error('Unexpected order status ' + reply.status);
    const data = await json(reply);
    if (expected === 201) {
      if (data.product !== product || data.quantity !== quantity ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(data.id) ||
          ids.has(data.id) || reply.headers.get('location') !== '/api/orders/' + data.id)
        throw Error('Invalid order receipt');
      ids.add(data.id);
    } else if (data.error !== (expected === 409 ? 'insufficient stock' : 'inventory unavailable'))
      throw Error('Unexpected order failure');
    statuses.push(reply.status);
  }
  return statuses;
}
