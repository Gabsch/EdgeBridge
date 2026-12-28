import { budget, decode, encode, hop } from './http.mjs';

const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'OPTIONS', 'DELETE']);
const requestLimit = 65536, responseLimit = 262144, block = 32768;

function request(value, signal) {
  const { url, method, headers: fields, body } = JSON.parse(value);
  if (!methods.has(method) || typeof url !== 'string' || url.length > 8192) throw Error('Invalid request');
  const target = new URL(url);
  if (target.username || target.password || target.hash ||
      !(target.protocol === 'https:' || (target.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)))) throw Error('Invalid origin');

  const headers = new Headers();
  const charge = budget(16384, 400);
  for (const [field, values] of Object.entries(fields)) {
    const name = field.toLowerCase();
    if (hop.has(name) || name === 'host' || name === 'content-length' || !Array.isArray(values))
      throw Error('Unsupported request header');
    for (const item of values) {
      if (typeof item !== 'string') throw Error('Invalid header');
      charge(name, item);
      headers.append(name, item);
    }
  }
  let bytes;
  if (body != null) {
    if (typeof body !== 'string' || body.length > 4 * Math.ceil(requestLimit / 3)) throw Error('Body limit');
    bytes = decode(body);
    if (bytes.length > requestLimit) throw Error('Body limit');
  }
  // The binding is fixed by the deployment. Never follow a redirect with
  // application credentials or fall back to an ambient network connection.
  return new Request(target, { method, headers, body: bytes, signal, redirect: 'manual' });
}

function describe(response, method, state) {
  const { headers, status } = response;
  const fields = Object.create(null);
  const charge = budget(16384, 502);
  const nominated = headers.get('connection') ?? '';
  if (nominated.length > 16384) throw Error('Header limit');
  const connection = new Set(nominated.toLowerCase().split(',').map(s => s.trim()));
  if (status < 200 || status > 599) throw Error('Unsupported response');
  for (const [field, value] of headers) {
    const name = field.toLowerCase();
    if (name === 'set-cookie' && headers.getSetCookie) continue;
    charge(name, value);
    if (!hop.has(name) && !connection.has(name)) (fields[name] ??= []).push(value);
  }
  if (headers.getSetCookie) {
    for (const value of headers.getSetCookie()) {
      charge('set-cookie', value);
      if (!connection.has('set-cookie')) (fields['set-cookie'] ??= []).push(value);
    }
  }
  const encoding = headers.get('content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') throw Error('Unsupported encoding');
  const length = headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || headers.has('transfer-encoding')))
    throw Error('Invalid response length');
  if (method === 'HEAD' || status === 304) {
    // Representation metadata may describe a much larger resource.
    discard(state);
  } else {
    state.expected = length === null ? undefined : Number(length);
    if (state.expected > responseLimit || (state.expected && !state.reader)) throw Error('Response limit');
  }
  return JSON.stringify({ status, headers: fields });
}

function discard(state) {
  const reader = state.reader;
  state.reader = undefined;
  if (reader) {
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function open(env, state, value) {
  const req = request(value, state.controller.signal);
  const response = await env.HTTP_ORIGIN.fetch(req);
  if (state.closed) {
    response.body?.cancel().catch(() => {});
    throw Error('Closed exchange');
  }
  state.reader = response.body?.getReader();
  return describe(response, req.method, state);
}

async function read(state) {
  if (!state.reader) return '';
  while (!state.rest?.byteLength) {
    const { done, value } = await state.reader.read();
    if (state.closed) throw Error('Closed exchange');
    if (done) {
      state.reader.releaseLock();
      state.reader = undefined;
      if (state.expected !== undefined && state.total !== state.expected) throw Error('Truncated response');
      return '';
    }
    state.total += value.byteLength;
    if (state.total > (state.expected ?? responseLimit)) throw Error('Response limit');
    state.rest = value;
  }
  const bytes = state.rest.subarray(0, block);
  state.rest = state.rest.subarray(bytes.length);
  return encode(bytes);
}

// One per incoming invocation. Imports can run on a different invocation's
// stack. Only advance() and close() may touch a binding, reader or controller.
export function createClient(env, track) {
  const active = new Map();
  function hasCapacity() {
    // Disposing a response releases its managed slot synchronously. Permit
    // one replacement per canceled exchange until the next owner turn.
    if (active.size < 8) return true;
    if (active.size >= 16) return false;
    let live = 0;
    for (const state of active.values()) if (!state.canceled) live++;
    return live < 8;
  }
  function release(key, state, completed = false) {
    if (state.closed) return;
    state.closed = true;
    active.delete(key);
    track?.(-1);
    state.job?.complete(null);
    state.job = undefined;
    if (!completed) state.controller?.abort();
    discard(state);
    state.rest = undefined;
  }

  return {
    post(key, op, value, complete) {
      let state = active.get(key);
      if (op === 'open' && !state && hasCapacity()) {
        state = { total: 0 };
        active.set(key, state);
        track?.(1);
      } else if (op !== 'read' || !state || state.job || state.canceled) {
        throw Error('Unavailable HTTP exchange');
      }
      // Importing code may currently be on a sibling's stack. Creating a
      // promise there would tie its continuation to that sibling's lifetime.
      state.job = { op, value, complete };
    },
    cancel(key) {
      const state = active.get(key);
      if (state) state.canceled = true;
    },
    advance() {
      for (const [key, state] of active) if (state.canceled) release(key, state);
      for (const [key, state] of active) {
        const job = state.job;
        if (!job || job.running) continue;
        job.running = true;
        state.controller ??= new AbortController();
        const task = job.op === 'open' ? open(env, state, job.value) : read(state);
        task.then(result => {
          if (state.closed) return;
          if (state.canceled) { release(key, state); return; }
          state.job = undefined;
          if (job.op === 'read' && result === '') release(key, state, true);
          job.complete(result);
        }, () => release(key, state));
      }
    },
    close() {
      for (const [key, state] of active) release(key, state);
    }
  };
}
