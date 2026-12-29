// The real browser client owns negotiation, handshake, polling and the hub protocol.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');

const gateway = '(name="gateway",worker=(compatibilityDate="2026-01-01",modules=[' +
  '(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))';
const client = 'package/dist/browser/signalr.min.js';

async function within(action, name) {
  let timer;
  try {
    return await Promise.race([action, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(name + ' timed out')), 12000);
    })]);
  } finally { clearTimeout(timer); }
}

async function native() {
  const child = spawn('dotnet', ['app/Kestrel/bin/Release/net10.0/Kestrel.dll'],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  const done = once(child, 'close');
  const stop = async () => { child.kill('SIGKILL'); await done; };
  const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const port = Number(line);
      if (Number.isSafeInteger(port) && port > 0) return { port, stop };
    }
    throw Error('Kestrel did not start');
  } finally { clearTimeout(timer); }
}

async function connect(browser, host) {
  const page = await browser.newPage();
  const events = [];
  let pollPath;
  const origin = 'http://127.0.0.1:' + host.port;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && ['/', '/probe', '/probe/negotiate'].includes(url.pathname))
      return route.continue();
    events.push('unexpected URL');
    return route.abort();
  });
  page.on('response', response => {
    const url = new URL(response.url());
    const method = response.request().method();
    if (method === 'GET' && url.pathname === '/probe' && url.searchParams.has('id'))
      pollPath = url.pathname + url.search;
    events.push(method + ' ' + url.pathname + ' ' + response.status());
  });
  page.on('websocket', () => events.push('websocket'));
  await page.goto(origin + '/', {timeout: 10000});
  await page.addScriptTag({path: client});
  await within(page.evaluate(async () => {
    const s = window.signalR;
    window.received = [];
    window.hub = new s.HubConnectionBuilder().withUrl('/probe',
      {transport: s.HttpTransportType.LongPolling}).build();
    hub.on('Updated', n => received.push(n));
    await hub.start();
  }), 'hub.start');
  assert(events.includes('POST /probe/negotiate 200'));
  assert(events.includes('POST /probe 200'));
  assert(pollPath);
  assert(!events.includes('websocket'));
  return {
    events, pollPath, page,
    invoke: n => within(page.evaluate(x => hub.invoke('Add', x), n), 'Add'),
    received: () => page.evaluate(() => received),
    stop() {
      events.push('stopping');
      return within(page.evaluate(() => hub.stop()), 'hub.stop');
    }
  };
}

async function counts(call, host, expected) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const result = await call(host, '/counts');
    assert.equal(result.status, 200);
    if (result.text === expected) return;
    if (attempt === 29) assert.equal(result.text, expected, 'connected,disconnected,invocations');
    await delay(50);
  }
}

async function control(browser, host, call) {
  const a = await connect(browser, host);
  try {
    const outcome = await a.page.evaluate(() => Promise.race([
      hub.invoke('Add', 5).then(() => 'resolved', () => 'rejected'),
      new Promise(resolve => setTimeout(() => resolve(hub.state), 5500))
    ]));
    assert.equal(outcome, 'Connected', 'unexpected stock handler outcome');
    assert.deepEqual(await a.received(), []);
    assert(a.events.filter(e => e === 'POST /probe 200').length >= 2, 'missing invocation POST');
    assert(a.events.filter(e => e === 'GET /probe 200').length >= 4, 'missing completed polls');
    assert(a.events.every(e => e.endsWith(' 200')), 'unexpected transport status');
    await counts(call, host, '0,0,0');
  } finally { await a.page.close(); }
}

async function positive(browser, host, call, other) {
  const a = await connect(browser, host);
  const b = await connect(browser, host);
  try {
    if (other) {
      // Reuse the synthetically generated transport token once, only on the wrong host.
      assert.equal((await call(other, a.pollPath)).status, 404);
      await counts(call, other, '0,0,0');
    }
    assert.deepEqual(await Promise.all([a.invoke(5), b.invoke(40)]), [5, 40]);
    // Force an idle poll to complete before sending new work on the same connection.
    const polls = c => c.events.filter(event => event === 'GET /probe 200').length;
    const initial = [polls(a), polls(b)];
    await delay(2600);
    assert(polls(a) > initial[0] && polls(b) > initial[1], 'no successful idle poll');
    assert.deepEqual(await Promise.all([b.invoke(2), a.invoke(3)]), [42, 8]);
    assert.deepEqual(await a.received(), [5, 8]);
    assert.deepEqual(await b.received(), [40, 42]);
    await counts(call, host, '2,0,4');
    await a.stop();
    await counts(call, host, '2,1,4');
    assert.equal((await call(host, a.pollPath)).status, 404);
    assert.equal(await b.invoke(-1), 41);
    assert.deepEqual(await b.received(), [40, 42, 41]);
    await b.stop();
    await counts(call, host, '2,2,5');
    assert.equal((await call(host, b.pollPath)).status, 404);
    for (const { events } of [a, b]) {
      const boundary = events.indexOf('stopping');
      const shutdown = events.slice(boundary + 1);
      assert(boundary > 0 && events.slice(0, boundary).every(e => e.endsWith(' 200')),
        'unexpected browser request, transport or HTTP status');
      assert(shutdown.includes('DELETE /probe 202'), 'expected graceful transport cleanup');
      // Client stop can send the final close POST concurrently with transport DELETE.
      const late = shutdown.filter(e => e === 'POST /probe 404').length;
      assert(late <= 1 && shutdown.every(e => ['POST /probe 200', 'GET /probe 200', 'DELETE /probe 202',
        'POST /probe 404'].includes(e)), 'unexpected shutdown response');
      if (late) console.log('Observed a late POST 404 during stop');
    }
  } finally { await Promise.all([a.page.close(), b.page.close()]); }
}

async function main() {
  const { managed, call, bundle } = await import('../bound-state/consumer.mjs');
  const {assemblies} = JSON.parse(readFileSync(bundle + '/manifest.json', 'utf8'));
  assert(assemblies.some(name => name.startsWith('Microsoft.AspNetCore.SignalR.Core.')));
  assert(!assemblies.some(name => name.includes('Kestrel')));
  const variant = process.argv[2];
  assert(['Worker', 'Stock'].includes(variant));
  const browser = await chromium.launch({executablePath: process.env.HUB_CHROMIUM});
  try {
    if (variant === 'Stock') {
      const server = await native();
      try {
        await positive(browser, server, call);
        console.log('Kestrel PASS, Chromium ' + browser.version());
      } finally { await server.stop(); }
    }
    for (const node of [false, true]) {
      const host = await managed(gateway, node);
      let other;
      try {
        await counts(call, host, '0,0,0');
        if (variant === 'Stock') {
          await control(browser, host, call);
        } else {
          other = await managed(gateway, node);
          await positive(browser, host, call, other);
        }
        console.log(variant, node ? 'nodejs_compat' : 'plain',
          variant === 'Stock' ? 'expected stall after handshake' : 'PASS 2,2,5');
      } finally {
        await host.stop();
        if (other) await other.stop();
      }
    }
  } finally { await browser.close(); }
}

main().catch(error => {
  // Avoid Playwright logs with transient connection tokens.
  console.error('Hub probe failed', error.code ?? error.name, error.stack?.match(/verify\.cjs:\d+:\d+/)?.[0]);
  process.exitCode = 1;
});
