// Run from the freshly built samples/Worker directory. Both sockets use OS-assigned
// loopback ports. No runtime source, Worker module or HTTP signal is synthesized.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const workerd = process.env.WORKERD || 'workerd';

function configure(dir, port, flags) {
  const sources = 'dist/server';
  copyFileSync(join(import.meta.dirname, 'wrapper.mjs'), join(dir, 'wrapper.mjs'));
  const names = readdirSync(sources).filter(name => name !== 'page.js');
  assert.ok(names.includes('index.js') && names.includes('mono.wasm'));
  for (const name of names) {
    assert.match(name, /^[a-zA-Z0-9._-]+\.(?:m?js|wasm)$/);
    copyFileSync(join(sources, name), join(dir, name));
  }
  const modules = ['wrapper.mjs', ...names].map(name => {
    const type = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return `(name = "${name}", ${type} = embed "${name}")`;
  });
  writeFileSync(join(dir, 'server.capnp'), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "sample", worker = (compatibilityDate = "2026-01-01",
      compatibilityFlags = ${JSON.stringify(flags)},
      modules = [${modules.join(',\n        ')}],
      bindings = [(name = "ORIGIN", service = "origin")])),
    (name = "origin", external = (address = "${host}:${port}", http = ()))
  ],
  sockets = [(name = "http", address = "${host}:0", http = (), service = "sample")]
);
`);
}

async function run(flags) {
  const dir = mkdtempSync(join(tmpdir(), 'edgebridge-disconnect-'));
  const events = [], logs = [], urls = [], sockets = [];
  let gate, survivor, fault, child, exited, port;
  let ioClosed = false, flushed = false, partialClosed = false;
  const matching = type => events.filter(event => event.type === type);
  const scopes = tag => logs.flatMap(line =>
    [...line.matchAll(new RegExp('SAMPLE_' + tag + '=(\\d+)', 'g'))].map(m => Number(m[1])));
  const origin = createServer((request, response) => {
    urls.push(request.url);
    if (request.url === '/prepare' && !gate) {
      gate = response;
    } else if (request.url === '/io/AbortA') {
      // Hold the origin request open until the caller's abort closes this response.
      response.once('close', () => { ioClosed = !response.writableEnded; });
    } else if (request.url === '/io/SurvivorB' && !survivor) {
      survivor = response;
    } else if (request.url === '/io/PartialA') {
      // Send headers and a first chunk. Deliberately never send the terminating chunk.
      response.once('close', () => { partialClosed = !response.writableEnded; });
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.write('partial-body', error => { if (error) fault = error; else flushed = true; });
    } else if (['/io/FirstB', '/io/RecoverB', '/io/FinalB'].includes(request.url)) {
      response.end('origin-' + request.url.slice(4));
    } else {
      fault = Error('Unexpected service call: ' + request.url);
      response.writeHead(500).end();
    }
  });

  async function until(description, condition) {
    const expires = Date.now() + 8000;
    while (!condition()) {
      if (fault) throw fault;
      if (Date.now() >= expires) throw Error('Timed out waiting for ' + description);
      await delay(5); // Poll evidence only. Barriers control ordering.
    }
  }
  async function raw(value) {
    const socket = createConnection({host, port});
    sockets.push(socket);
    socket.on('error', error => { fault = error; });
    socket.on('data', () => { fault = Error('Unexpected HTTP response for ' + value); });
    await once(socket, 'connect');
    socket.write(`GET /api/io/${value} HTTP/1.1\r\nHost: local.invalid\r\n\r\n`);
    return socket;
  }
  async function success(value) {
    const response = await fetch(`http://${host}:${port}/api/io/${value}`, {
      signal: AbortSignal.timeout(15000), redirect: 'error'
    });
    const text = await response.text();
    assert.equal(response.status, 200, value + ': ' + text);
    const scope = Number(response.headers.get('x-sample-scope'));
    assert.ok(Number.isSafeInteger(scope) && scope > 0);
    assert.deepEqual(JSON.parse(text), {input: value, output: 'origin-' + value, scope});
    return scope;
  }
  try {
    origin.listen(0, host);
    await once(origin, 'listening');
    configure(dir, origin.address().port, flags);
    child = spawn(workerd, ['serve','--control-fd=3','server.capnp'], {
      cwd: dir, env: { PATH: process.env.PATH, PWD: dir },
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'], timeout: 35000, killSignal: 'SIGKILL'
    });
    exited = once(child, 'close');
    exited.then(([code, signal]) => { fault = Error('workerd exited: ' + (signal ?? code)); },
      error => { fault = error; });
    for (const input of [child.stdout, child.stderr]) {
      createInterface({input}).on('line', line => {
        logs.push(line);
        const marker = 'DISCONNECT_EVENT=';
        if (line.includes(marker)) events.push(JSON.parse(line.split(marker)[1]));
      });
    }
    createInterface({input: child.stdio[3]}).on('line', line => {
      const row = JSON.parse(line);
      if (row.event === 'listen' && row.socket === 'http') port = row.port;
    });
    await until('workerd listener', () => port);

    const starter = await raw('FirstA');
    await until('blocked startup', () => gate && matching('start').length === 1);
    const waiting = success('FirstB');
    waiting.catch(error => { fault = error; });
    await until('second startup waiter', () => matching('start').length === 2);
    // A TCP FIN can be a valid half-close. RST unambiguously drops the client.
    starter.resetAndDestroy();
    await until('startup cancellation', () => matching('cancel').length && matching('finish').length);
    assert.equal(matching('dispatch').length, 0);
    assert.equal(matching('finish')[0].active, 1);
    assert.equal(gate.destroyed, false, 'First caller took down shared startup');
    gate.end('release');
    const firstScope = await waiting;
    await until('startup recovery', () => matching('finish').length === 2);

    const active = await raw('AbortA');
    await until('outstanding managed I/O', () => urls.includes('/io/AbortA') && scopes('CREATED').length === 2);
    const parallel = success('SurvivorB');
    parallel.catch(error => { fault = error; });
    await until('two simultaneous managed origin operations', () => survivor && scopes('CREATED').length === 3);
    assert.equal(ioClosed, false);
    active.resetAndDestroy();
    await until('upstream disconnect, managed cancellation and disposal', () =>
      ioClosed && matching('finish').length === 3 && scopes('CANCELED').length && scopes('DISPOSED').length === 2);
    assert.equal(survivor.destroyed, false, 'A canceled the outstanding request owned by B');
    survivor.end('origin-SurvivorB');
    const parallelScope = await parallel;
    const recovered = await success('RecoverB');
    await until('origin recovery', () => matching('finish').length === 5 && scopes('DISPOSED').length === 4);

    const partial = await raw('PartialA');
    await until('active response-body read', () =>
      flushed && matching('run').some(e => e.op === 'read' && e.id === matching('start')[5]?.id));
    assert.equal(partialClosed, false);
    partial.resetAndDestroy();
    await until('upstream body disconnect, managed cancellation and disposal', () =>
      partialClosed && matching('finish').length === 6 && scopes('CANCELED').length === 2 && scopes('DISPOSED').length === 5);
    const finalScope = await success('FinalB');
    await until('final disposal', () => matching('finish').length === 7 && scopes('DISPOSED').length === 6);
    if (fault) throw fault;

    const ids = type => matching(type).map(e => e.id);
    const starts = ids('start');
    assert.equal(new Set(starts).size, 7);
    assert.deepEqual(ids('cancel'), [starts[0], starts[2], starts[5]]);
    assert.deepEqual(ids('dispatch'), starts.slice(1));
    assert.deepEqual(ids('finish'), starts);
    assert.deepEqual(ids('timeout'), []);
    assert.deepEqual(ids('retire'), []);
    for (const [i, record] of matching('finish').entries()) {
      assert.deepEqual([record.active, record.queued, record.running, record.managed],
        i === 2 ? [1, 0, 1, 1] : [i === 0 ? 1 : 0, 0, 0, 0], 'Undrained invocation ' + i);
    }
    assert.deepEqual(urls, ['/prepare', '/io/FirstB', '/io/AbortA', '/io/SurvivorB', '/io/RecoverB', '/io/PartialA', '/io/FinalB']);
    const created = scopes('CREATED');
    assert.equal(new Set(created).size, 6);
    assert.deepEqual(created, [firstScope, scopes('CANCELED')[0], parallelScope, recovered, scopes('CANCELED')[1], finalScope]);
    assert.deepEqual(scopes('CANCELED'), [created[1], created[4]]);
    assert.deepEqual(scopes('DISPOSED'), created);
    console.log('PASS disconnect (' + flags.join(', ') + '): one shared startup, TCP resets during startup, origin headers and partial response body, concurrent sibling survived, six scopes disposed, recovery and zero pending operations.');
  } catch (error) {
    console.error({flags, urls, ioClosed, flushed, partialClosed, logs});
    throw error;
  } finally {
    for (const socket of sockets) socket.destroy();
    origin.close();
    origin.closeAllConnections();
    if (child) {
      child.kill('SIGKILL');
      await exited;
    }
    rmSync(dir, {recursive:true, force:true});
  }
}

await run(['new_module_registry', 'enable_request_signal']);
await run(['new_module_registry', 'enable_request_signal', 'nodejs_compat']);
