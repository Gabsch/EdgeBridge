// Both protocols are buffered. Only the owning invocation touches the stream.
export class HttpError extends Error {
  constructor(status) {
    super('HTTP adapter error ' + status);
    this.status = status;
  }
}

const utf8 = new TextEncoder();
const hop = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

function unsupportedResponseField(name) {
  return hop.has(name) && name !== 'connection' && name !== 'keep-alive';
}

function budget(limit, status) {
  let count = 0;
  return (name, value) => {
    // Count wire delimiters too. Avoid encoding a value already known to be too large.
    if (++count > 100 || name.length + value.length + 4 > limit) throw new HttpError(status);
    limit -= utf8.encode(name).length + utf8.encode(value).length + 4;
    if (limit < 0) throw new HttpError(status);
  };
}

function encode(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(text);
}

function decode(body) {
  if (typeof Uint8Array.fromBase64 === 'function') {
    // Even strict decoding ignores ASCII whitespace. The envelope permits
    // only canonical Base64, including zero unused bits in the last quartet.
    if (/\s/.test(body)) throw new HttpError(500);
    return Uint8Array.fromBase64(body, {lastChunkHandling:'strict'});
  }
  const text = atob(body);
  if (btoa(text) !== body) throw new HttpError(500);
  return Uint8Array.from(text, c => c.charCodeAt(0));
}

// Negotiate once during startup, after the first request may already have
// been read. Only an absent or incompatible capability can select fallback.
// Never replay a managed invocation after an interop failure.
export function createBodyChannel(requested = 'base64-v1', onSelected) {
  if (requested !== 'base64-v1' && requested !== 'binary-v2')
    throw TypeError('Unknown EdgeBridge body transport');
  if (onSelected !== undefined && typeof onSelected !== 'function')
    throw TypeError('Expected a transport observer');
  const wantBytes = requested === 'binary-v2';
  let bound = false, binary = false;
  return {
    wantBytes,
    get binary() { return binary; },
    bind(host) {
      if (bound) throw Error('Body transport already selected');
      bound = true;
      binary = wantBytes && typeof host.BodyTransportVersion === 'function' &&
        typeof host.StartBinary === 'function' && typeof host.TakeBody === 'function' &&
        host.BodyTransportVersion() === 2;
      onSelected?.(binary ? 'binary-v2' : 'base64-v1');
    },
    begin(host, id, request) {
      if (!bound) throw Error('Unbound body transport');
      if (binary) {
        const {body, ...metadata} = request;
        if (!(body instanceof Uint8Array)) throw TypeError('Expected a request byte array');
        host.StartBinary(id, JSON.stringify({...metadata, version:2, body:''}), body);
      } else {
        const input = wantBytes ? {...request, body:encode(request.body)} : request;
        host.Start(id, JSON.stringify(input));
      }
    },
    finish(host, id, wire) {
      const reply = JSON.parse(wire);
      if (reply?.version !== (binary ? 2 : 1)) throw new HttpError(500);
      if (binary) {
        if (reply.body !== '') throw new HttpError(500);
        reply.body = host.TakeBody(id);
      }
      return reply;
    }
  };
}

async function readBytes(stream, signal, limit, expected, binary) {
  if (expected > limit) throw new HttpError(413);
  if (!stream) {
    if (expected) throw new HttpError(400);
    return binary ? new Uint8Array() : '';
  }
  const reader = stream.getReader();
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, {once:true});
  try {
    let used = 0;
    let bytes = new Uint8Array(expected ?? Math.min(limit, 4096));
    for (;;) {
      const {done, value} = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      const end = used + value.byteLength;
      if (end > limit) throw new HttpError(413);
      if (expected !== undefined && end > expected) throw new HttpError(400);
      if (end > bytes.length) {
        const next = new Uint8Array(Math.min(limit, Math.max(end, bytes.length * 2)));
        next.set(bytes);
        bytes = next;
      }
      bytes.set(value, used);
      used = end;
    }
    if (expected !== undefined && expected !== used) throw new HttpError(400);
    const data = bytes.subarray(0, used);
    return binary ? data : encode(data);
  } catch (error) {
    signal.throwIfAborted();
    cancel();
    throw error instanceof HttpError ? error : new HttpError(400);
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

// A workerd listener can deliver a dotted decimal name that the URL
// constructor tries to parse as IPv4. Preserve that literal routing input
// only with a corroborating Host. Never construct an outbound URL from it.
function requestOrigin(input, host) {
  try { return new URL(input); }
  catch {
    const parts = /^(https?:)\/\/([^/?#]{1,259})(?=[/?#]|$)/i.exec(input);
    if (!parts || host?.length !== 1 || host[0] !== parts[2]) throw new HttpError(400);
    const [name, port, extra] = parts[2].split(':');
    const labels = name.split('.');
    if (extra !== undefined || (port !== undefined && (!/^\d{1,5}$/.test(port) || Number(port) > 65535)) ||
        name.length > 253 || labels.length < 2 ||
        labels.some(label => !/^(?:0|[1-9]\d{0,62})$/.test(label)))
      throw new HttpError(400);
    return {protocol:parts[1].toLowerCase(), host:parts[2]};
  }
}

export function createHttpCodec({
  maxRequestBytes = 65536, maxResponseBytes = 262144, maxHeaderBytes = 16384,
  maxTargetBytes = 8192, pathBase = '', bodyChannel
} = {}) {
  for (const limit of [maxRequestBytes, maxResponseBytes, maxHeaderBytes, maxTargetBytes]) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw RangeError('Invalid HTTP limit');
  }
  if (typeof pathBase !== 'string' || (pathBase && (!pathBase.startsWith('/') || pathBase.endsWith('/'))))
    throw TypeError('Expected an empty path base or a prefix such as /app');

  async function read(request, signal = request.signal) {
    signal.throwIfAborted();
    const {method, headers: source} = request;
    if (method === 'CONNECT' || source.has('upgrade') || source.has('trailer')) throw new HttpError(501);
    // Keep the origin-form target exposed by Fetch, including a bare trailing '?'.
    const rawTarget = request.url.replace(/^https?:\/\/[^/?#]*/i, '').split('#', 1)[0] || '/';
    if (rawTarget.length > maxTargetBytes || utf8.encode(rawTarget).length > maxTargetBytes)
      throw new HttpError(414);
    const queryAt = rawTarget.indexOf('?');
    const queryString = queryAt < 0 ? '' : rawTarget.slice(queryAt);
    const encoded = queryAt < 0 ? rawTarget : rawTarget.slice(0, queryAt);
    let path;
    // A percent-encoded slash is data in a segment, not a routing separator.
    try { path = decodeURIComponent(encoded.replace(/%2f/ig, s => '%25' + s.slice(1))); }
    catch { throw new HttpError(400); }
    if (!path.startsWith('/') || /[\0\r\n]/.test(path)) throw new HttpError(400);
    if (path !== pathBase && !path.startsWith(pathBase + '/')) throw new HttpError(404);

    const charge = budget(maxHeaderBytes, 431);
    const headers = Object.create(null);
    const nominated = source.get('connection') ?? '';
    if (nominated.length > maxHeaderBytes) throw new HttpError(431);
    const connection = new Set(nominated.toLowerCase().split(',').map(s => s.trim()));
    for (const [field, value] of source) {
      const name = field.toLowerCase();
      charge(name,value);
      if (hop.has(name) || connection.has(name)) continue;
      // Preserve the Fetch field value. Splitting on commas would corrupt quoted strings.
      (headers[name] ??= []).push(value);
    }
    const url = requestOrigin(request.url, headers.host);
    if (!headers.host) {
      charge('host',url.host);
      headers.host = [url.host];
    }
    const length = source.get('content-length');
    const transfer = source.get('transfer-encoding');
    if (length !== null && (!/^\d+$/.test(length) || transfer !== null)) throw new HttpError(400);
    if (transfer !== null && transfer.toLowerCase() !== 'chunked') throw new HttpError(501);
    const body = await readBytes(request.body, signal, maxRequestBytes, length === null ? undefined : Number(length), bodyChannel?.wantBytes);
    return {version:1, method, scheme:url.protocol.slice(0, -1), rawTarget, pathBase,
      path:path.slice(pathBase.length), queryString, headers, body, canHaveBody:body.length > 0 || transfer !== null};
  }

  function buildResponse(reply, method) {
    const {version, status, headers: fields, body} = reply;
    const binary = bodyChannel?.binary;
    if (version !== (binary ? 2 : 1) || !Number.isInteger(status) || status < 200 || status > 599 ||
        !fields || typeof fields !== 'object' || Array.isArray(fields) ||
        (binary ? !(body instanceof Uint8Array) :
          typeof body !== 'string' || body.length % 4 || body.length > 4 * Math.ceil(maxResponseBytes / 3)))
      throw new HttpError(500);
    const headers = new Headers();
    const charge = budget(maxHeaderBytes, 500);
    for (const [name, values] of Object.entries(fields)) {
      if (unsupportedResponseField(name.toLowerCase()) || !Array.isArray(values) || !values.length)
        throw new HttpError(500);
      for (const value of values) {
        if (typeof value !== 'string') throw new HttpError(500);
        charge(name, value);
        headers.append(name, value);
      }
    }
    const bytes = binary ? body : decode(body);
    if (bytes.length > maxResponseBytes) throw new HttpError(500);
    const empty = method === 'HEAD' || status === 204 || status === 205 || status === 304;
    const length = headers.get('content-length');
    if (length !== null) {
      if (empty) {
        // HEAD and 304 may describe a different representation length.
        if (!/^(0|[1-9]\d{0,18})$/.test(length) || (length.length === 19 && length > '9223372036854775807'))
          throw new HttpError(500);
        if (status === 204) headers.delete('content-length');
        if (status === 205) headers.set('content-length', '0');
      } else if (length !== String(bytes.length)) throw new HttpError(500);
    }

    // Validate and charge the full record before removing connection-local fields.
    // Fetch merges repeated Connection values and deletes field names case-insensitively.
    const connection = headers.get('connection');
    if (connection !== null) {
      for (const token of connection.toLowerCase().split(',')) {
        const name = token.trim();
        if (!name || unsupportedResponseField(name)) throw new HttpError(500);
        // Dropping the encoding would deliver compressed bytes as identity.
        if (name === 'content-encoding' && headers.has(name)) throw new HttpError(500);
        headers.delete(name);
      }
      headers.delete('connection');
    }
    headers.delete('keep-alive');
    const init = {status, headers};
    // The application supplied encoded bytes. Automatic encoding would compress them twice.
    if (headers.has('content-encoding')) init.encodeBody = 'manual';
    return new Response(empty || !bytes.length ? null : bytes, init);
  }

  return {
    read,
    write(reply, method) {
      // Fetch rejects malformed header names, values and base64. Map these to
      // an adapter failure without exposing the managed payload in the error.
      try { return buildResponse(reply, method); }
      catch { throw new HttpError(500); }
    }
  };
}

export { budget, decode, encode, hop };
