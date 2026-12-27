// Appended only to the fixture's private copy of index.js.
import { env } from 'cloudflare:workers';
let pumping;
let resumedBy;
const faults = [];
const events = [];
const canceled = [];
const queued = new Map();
const unread = new Map();
const origin = (op, key, init) => env.ORIGIN.fetch('https://fixture.invalid/' + op + '/' + key, init);
function disposed(key, id) { events.push({ key, id }); }
async function roundTrip(key) {
  if (key.startsWith('Resume')) {
    const owner = key.slice(6);
    if (owner === 'SuccessB') {
      resumedBy = pumping ?? 'unknown';
      console.log('Resumption ' + owner + ' in pump ' + resumedBy + ', ' + (useQueue ? 'queued' : 'direct'));
    }
    if (!useQueue) return readAfterDispatch(owner);
    if (queued.has(owner)) throw Error('Duplicate queued operation');
    return new Promise((resolve, reject) => queued.set(owner, {resolve, reject}));
  }
  if (unread.has(key)) throw Error('Duplicate fixture key ' + key);
  const stream = await origin('stream', key);
  if (key === 'SuccessB') console.log('Opened service response for SuccessB');
  if (key === 'CancelA') {
    // The origin acknowledges that this subrequest entered before B can start.
    const controller = new AbortController();
    const waiting = origin('blocked', key, {signal: controller.signal}).then(
      () => 'completed', error => error.name);
    await (await origin('enter', key)).text();
    controller.abort();
    const outcome = await waiting;
    await stream.body.cancel();
    canceled.push(outcome);
    throw Error('Canceled subrequest: ' + outcome);
  }
  const reply = await origin('enter', key);
  if (!reply.ok) {
    await stream.body.cancel();
    faults.push(key + ':' + reply.status);
    throw Error('Injected service fault ' + reply.status + ' ' + await reply.text());
  }
  unread.set(key, stream);
  return reply.text();
}
async function readAfterDispatch(key) {
  const stream = unread.get(key);
  unread.delete(key);
  let body;
  try { body = await stream?.text(); }
  catch (error) {
    console.error('Host body read failed for ' + key + ' on ' + (useQueue ? 'queued' : 'direct') + ' path: ' + error.message);
    throw error;
  }
  if (body !== 'body-' + key) throw Error('Stream ownership mismatch ' + key);
  return body;
}
