import { DurableObject } from 'cloudflare:workers';

const empty = status => new Response(null, {status, headers:{'cache-control':'no-store'}});
const data = record => Response.json(record, {headers:{'cache-control':'no-store'}});
const encoder = new TextEncoder();
const quota = 5, windowMs = 30000;
const route = /^\/v1\/(state|refresh|quota)\/([a-z0-9-]{1,48})$/;

function revision(request) {
  const match = /^"([1-9][0-9]*)"$/.exec(request.headers.get('if-match'));
  return match && Number.isSafeInteger(Number(match[1])) ? Number(match[1]) : null;
}

function authorize(request, env) {
  const tenant = request.headers.get('x-state-tenant');
  const bearer = request.headers.get('authorization');
  const grants = JSON.parse(env.GRANTS);
  const known = new Set();
  for (const [scope, tokens] of Object.entries(grants)) {
    if (!/^[a-z0-9-]{1,48}$/.test(scope) || !Array.isArray(tokens) || tokens.length === 0)
      throw Error('Configuration');
    for (const token of tokens) {
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || known.has(token))
        throw Error('Configuration');
      known.add(token);
    }
  }
  if (!tenant || !Object.hasOwn(grants,tenant) || !/^Bearer [a-f0-9]{64}$/.test(bearer)) return;
  const supplied = encoder.encode(bearer.slice(7));
  if (grants[tenant].some(token => crypto.subtle.timingSafeEqual(supplied, encoder.encode(token))))
    return tenant;
}

export default {
  async fetch(request, env) {
    try {
      const tenant = authorize(request, env);
      if (!tenant) return empty(403);
      const url = new URL(request.url);
      if (!route.test(url.pathname) || url.search) return empty(400);
      // The object gets no bearer, tenant header, cookies or externally controlled origin.
      const headers = new Headers();
      for (const name of ['content-type','if-match','x-state-ttl-ms'])
        if (request.headers.has(name)) headers.set(name, request.headers.get(name));
      return await env.STATE.getByName(tenant).fetch('https://object.test' + url.pathname,
        {method:request.method, body:request.body, headers});
    } catch {
      return empty(503);
    }
  }
};

async function readWrite(request) {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')) ||
      !request.body) return empty(400);
  const reader = request.body.getReader();
  const bytes = new Uint8Array(4096);
  let length = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) {
        await reader.cancel();
        return empty(413);
      }
      bytes.set(value, length);
      length += value.length;
    }
    const raw = new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(0,length));
    const input = JSON.parse(raw);
    // Exactly three primitive members. Reject duplicates that JSON.parse would overwrite.
    const keys = raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1;
    if (!input || Object.keys(input).length !== 3 ||
        keys !== 3 ||
        !Number.isSafeInteger(input.version) || input.version < 0 ||
        !Number.isSafeInteger(input.ttlMs) || input.ttlMs < 1 || input.ttlMs > 3600000 ||
        typeof input.value !== 'string' || !input.value.isWellFormed() ||
        encoder.encode(input.value).length > 1024) return empty(400);
    return input;
  } catch {
    return empty(400);
  } finally {
    reader.releaseLock();
  }
}

export class Tenant extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // AUTOINCREMENT prevents an old version matching a later recreation.
    this.sql.exec('CREATE TABLE IF NOT EXISTS records (' +
      'version INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, value TEXT, expires INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS limits (' +
      'name TEXT PRIMARY KEY, used INTEGER, expires INTEGER)');
  }

  async fetch(request) {
    const [, kind, name] = route.exec(new URL(request.url).pathname);
    if (kind === 'quota' || kind === 'refresh') {
      if (request.method !== 'POST') return empty(400);
      // The loopback HTTP hop can represent an empty POST as a zero-length stream.
      if (request.body) {
        const reader = request.body.getReader();
        if (!(await reader.read()).done) {
          await reader.cancel();
          return empty(400);
        }
      }
      if (kind === 'quota') return this.ctx.storage.transactionSync(() => this.consume(name, Date.now()));
      const version = revision(request);
      const ttl = request.headers.get('x-state-ttl-ms');
      if (!version || !/^[1-9][0-9]{0,6}$/.test(ttl) || Number(ttl) > 3600000) return empty(400);
      // One conditional update. Concurrent readers can refresh the same version
      // without changing it or reviving an expired, deleted or replaced record.
      const now = Date.now();
      const updated = this.sql.exec('UPDATE records SET expires=? WHERE name=? AND version=? AND expires>? ' +
        'RETURNING version', now + Number(ttl), name, version, now).toArray();
      return empty(updated.length === 1 ? 204 : 409);
    }
    let input;
    if (request.method === 'PUT') {
      input = await readWrite(request);
      if (input instanceof Response) return input;
    } else if (request.method === 'DELETE') {
      const version = revision(request);
      if (!version) return empty(400);
      input = {version};
    } else if (request.method !== 'GET') return empty(400);

    // All body reads complete before the synchronous transaction starts.
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.sql.exec('DELETE FROM records WHERE name=? AND expires<=?', name, now);
      const [row] = this.sql.exec('SELECT version,value FROM records WHERE name=?', name);
      if (request.method === 'GET') return row ? data(row) : empty(404);
      if (request.method === 'DELETE' && !row) return empty(404);
      if ((row?.version ?? 0) !== input.version) return empty(409);
      if (request.method === 'DELETE') {
        this.sql.exec('DELETE FROM records WHERE name=?', name);
        return empty(204);
      }
      const updated = this.sql.exec('INSERT OR REPLACE INTO records(name,value,expires) VALUES (?,?,?) ' +
        'RETURNING version,value', name, input.value, now + input.ttlMs).one();
      if (!Number.isSafeInteger(updated.version)) throw Error('Revision exhausted');
      return data(updated);
    });
  }

  consume(name, now) {
    const [row] = this.sql.exec('SELECT used,expires FROM limits WHERE name=?', name);
    const active = row && row.expires > now;
    const used = active ? row.used : 0;
    if (used >= quota) return empty(429);
    this.sql.exec('INSERT OR REPLACE INTO limits(name,used,expires) VALUES (?,?,?)',
      name, used+1, active ? row.expires : now + windowMs);
    return data({remaining:quota-used-1});
  }
}
