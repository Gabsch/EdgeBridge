// Disposable loopback configuration. Leave JS modules and the SDK bundle untouched.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

export async function startWorker(config, {cwd = process.cwd()} = {}) {
  const name = resolve(cwd, randomUUID() + '.capnp');
  writeFileSync(name, config, { flag: 'wx', mode: 0o600 });
  let child, timeout, exited;
  async function stop() {
    if (child) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  }
  try {
    // Config parse errors can include the original bindings. Do not pipe child diagnostics.
    child = spawn(process.env.WORKERD, ['serve', '--control-fd=3', name],
      {cwd, stdio: ['ignore', 'ignore', 'ignore', 'pipe']});
    exited = new Promise(done => child.once('close', done));
    child.once('error', () => child.stdio[3].destroy());
    timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
    for await (const line of createInterface({input: child.stdio[3]})) {
      const {port} = JSON.parse(line);
      if (Number.isSafeInteger(port) && port > 0) return {port, stop, pid:child.pid};
    }
    throw Error('Missing socket');
  } catch {
    await stop();
    throw Error('Local workerd failed to start');
  } finally {
    clearTimeout(timeout);
    rmSync(name, {force:true});
  }
}

