// Disposable loopback configuration. Leave JS modules and the SDK bundle untouched.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

export async function startWorker(config, {cwd = process.cwd(), observe} = {}) {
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
    // Retain only the synthetic numeric values from this offline fixture.
    child = spawn(process.env.WORKERD, ['serve', '--control-fd=3', name],
      {cwd, stdio: ['ignore', 'pipe', 'pipe', 'pipe']});
    for(const input of [child.stdout,child.stderr]){
      createInterface({input}).on('line',line=>{
        const match=/PRESSURE47=(\[[1-7],(?:0|257|262144),[01],[01]\])/.exec(line);
        if(match)observe?.(JSON.parse(match[1]));
      });
    }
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
