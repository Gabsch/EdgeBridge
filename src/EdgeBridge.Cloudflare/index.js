import { installMonoWakes } from './mono-wakes.mjs';
import * as settings from './assemblies.js';
import { createDispatcher } from './dispatch.mjs';
import { createBodyChannel } from './http.mjs';
import { createFetchHost } from './worker-host.mjs';
import { loadRuntime } from './load.mjs';

const {mainAssembly, version, wakeCallbacks} = settings;

// Only the current invocation advances its managed continuation queue.
function ownerDriver(host, advance, channel) {
  return {
    begin(id, request) {
      advance();
      channel.begin(host, id, request);
      const completion = Promise.withResolvers();
      return {
        response: completion.promise,
        pump() {
          advance();
          let wire;
          try { wire = host.Tick(id); }
          catch (error) {
            completion.reject(error);
            return;
          }
          if (wire === null) return;
          if (!wire) throw Error('Managed scheduler failed');
          try { completion.resolve(channel.finish(host, id, wire)); }
          catch (error) { completion.reject(error); }
        }
      };
    },
    httpReply: (id, exchange, result) => host.HttpReply(id, exchange, result),
    release: (id, retired) => host.ReleaseTransfer(id, retired),
    cancel: id => host.Cancel(id),
    activeCount: () => host.ActiveCount()
  };
}

async function readOrigin(body, signal) {
  if (!body) return '';
  const reader = body.getReader();
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, {once:true});
  try {
    const bytes = new Uint8Array(1024);
    let used = 0;
    for (;;) {
      const {done, value} = await reader.read();
      signal.throwIfAborted();
      if (done) return new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(0, used));
      if (value.byteLength > bytes.length - used) {
        cancel();
        throw Error('Origin response exceeds 1024 bytes');
      }
      bytes.set(value, used);
      used += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

// A per-request closure retains the response between the managed open and read.
function originOperations(env) {
  let response;
  const discard = () => { response?.body?.cancel().catch(() => {}); response = undefined; };
  return async (op, key, signal) => {
    signal.throwIfAborted();
    if (op === 'open') {
      // The managed guard serializes exchanges. A previous onReading callback
      // may have thrown after open, leaving its unread response behind.
      if (response) {
        signal.removeEventListener('abort', discard);
        discard();
      }
      if (!env.ORIGIN || typeof key !== 'string' || !/^[A-Za-z0-9]{1,1024}$/.test(key))
        throw Error('Expected ORIGIN binding and an alphanumeric key');
      response = await env.ORIGIN.fetch('https://origin.invalid/io/' + key, {signal});
      if (signal.aborted || response.status !== 200) {
        discard();
        throw Error('Origin request failed');
      }
      signal.addEventListener('abort', discard, {once:true});
      return '200';
    }
    if (op !== 'read' || !response) throw Error('No open origin response');
    signal.removeEventListener('abort', discard);
    const {body} = response;
    response = undefined;
    return readOrigin(body, signal);
  };
}

export function createWorker({prepare, hostStarted, bodyTransport = settings.bodyTransport, onTransportSelected, ...options} = {}) {
  const channel = createBodyChannel(bodyTransport, onTransportSelected);
  options.bodyChannel = channel;
  let stage;
  async function initialize(imports, signal) {
    stage = 'mono';
    const runtime = await loadRuntime({...imports, hostStarted() {
      signal.throwIfAborted();
      hostStarted?.();
    }});
    signal.throwIfAborted();
    stage = 'timers';
    const { advance, duringStartup } = installMonoWakes(runtime, wakeCallbacks);
    stage = 'entry';
    // runMain executes the consumer's top-level Configure call without exiting Mono.
    if (await duringStartup(runtime.runMain(mainAssembly, []), signal) !== 0) throw Error('Worker entry point failed');
    signal.throwIfAborted();
    stage = 'exports';
    const {EdgeBridge} = await duringStartup(runtime.getAssemblyExports(mainAssembly), signal);
    const host = EdgeBridge.Hosting.WorkerHost;
    signal.throwIfAborted();
    stage = 'aspnet';
    host.StartHost();
    while (!host.HostReady()) {
      signal.throwIfAborted();
      await scheduler.wait(1);
      signal.throwIfAborted();
      advance();
    }
    stage = 'body-transport';
    channel.bind(host);
    return ownerDriver(host, advance, channel);
  }
  const dispatch = createDispatcher(initialize, {
    ...options,
    async prepare(signal) {
      stage = 'module-registry';
      if (!import.meta.url) throw Error('The Worker needs new_module_registry');
      stage = 'preflight';
      if (prepare) await prepare(signal);
    },
    onStartupFailure({attempt, retryable, timedOut}) {
      console.error('EDGEBRIDGE_STARTUP=' + JSON.stringify({version, stage, attempt, retryable, timedOut}));
    }
  });
  return createFetchHost(dispatch, originOperations, options);
}

export default createWorker();
