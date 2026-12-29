import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { call } from '../bound-state/consumer.mjs';

const MiB = 1024 * 1024, uploadBytes = 65536, replyBytes = 262144;
const limit = 16 * MiB, reserve = MiB;
const draft = '/documents/draft', other = '/documents/other';

// Linux counters include the worker process and its co-located gateways.
// They are neither isolate limits nor a measure of .NET allocations.
function processMemory(pid) {
  const status = readFileSync('/proc/' + pid + '/status','utf8');
  const rss = Number(/^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1]);
  const peak = Number(/^VmHWM:\s+(\d+) kB$/m.exec(status)?.[1]);
  assert.ok(Number.isSafeInteger(rss) && rss > 0 && Number.isSafeInteger(peak) && peak > 0);
  return {rssKiB:rss, peakRssKiB:peak};
}

export async function pressure({app, editor, reader, note, sample, check, upload, read, cancellation, diagnostics, measureLarge}) {
  const held = [], memory = {};
  const request = (path, method = 'GET') => check(app, editor, method, '/pressure/' + path, 200);
  const marker = (id, ticket) => String.fromCharCode((ticket === editor ? 65 : 97) + id);
  const large = ticket => check(app,ticket,'POST','/pressure/upload/15',200,{
    body:marker(15,ticket).repeat(uploadBytes), text:marker(15,ticket).repeat(replyBytes)
  });

  async function stats(phase, count, done, rejected) {
    const reply = await check(app,editor,'GET','/pressure/stats',200,{text:null});
    const fields = reply.text.split(' ').map(Number);
    assert.ok(fields.length === 17 && fields.every(v=>Number.isSafeInteger(v) && v>=0));
    const [active, completed, live, peak, denied, abandoned, body, scratch, snapshot, transfer,
      managedBytes, actualLimit, actualReserve, ...current] = fields;
    assert.deepEqual(current,[count*replyBytes,count*786432,0,0]);
    assert.deepEqual([active,completed,live,denied,abandoned,actualLimit,actualReserve],
      [count, done, count*MiB, rejected, 0, limit, reserve]);
    assert.ok(peak >= live && peak <= limit && managedBytes > 0);
    memory[phase] = {live, managedBytes, ...processMemory(app.pid)};
    return {peak, live, abandoned, completed, denied, body, scratch, snapshot, transfer};
  }

  async function holdUntil(count, barrier) {
    for (let id=held.length; id<count; id++) {
      const ticket = id%2 ? reader : editor;
      const expected = marker(id,ticket);
      // Observe all rejections immediately, including during driver cleanup on failure.
      held.push(check(app,ticket,'POST','/pressure/upload/' + id,200,
        {body:expected.repeat(uploadBytes), text:expected}).then(()=>true,()=>false));
    }
    const reached = await Promise.race([request(barrier).then(()=>true), ...held.map(p=>p.then(()=>false))]);
    assert.ok(reached,'A holder exited before reaching the barrier');
  }

  let rejected = 0;
  async function expectEmpty(response, status) {
    const reply = await response;
    assert.equal(reply.status,status);
    assert.equal(reply.text,'');
    for (const name of ['x-document-probe','x-document-scope','x-document-ms','set-cookie','cache-control','etag','content-type'])
      assert.equal(reply.headers[name],undefined);
    if (status === 503) rejected++;
  }

  function overload(ticket) {
    return expectEmpty(call(app,'/pressure/upload/15','POST',{
      cookie:ticket,'content-type':'text/plain; charset=utf-8','content-length':String(uploadBytes)
    },marker(15,ticket).repeat(uploadBytes)),503);
  }

  await check(app,null,'GET','/pressure/stats',401);
  const own = await check(app,reader,'POST',draft,201,upload(note));
  await check(app,editor,'POST',draft+'/analyze',200,{text:'review-required'});
  await large(editor);
  await check(app,reader,'GET','/pressure/larger',200,{text:'x'.repeat(1025)});
  await stats('warm',0,0,0);

  await holdUntil(12,'loaded');
  await stats('loaded',12,0,0);
  // A real, successful maximum-size transfer finishes while the analyzer
  // is still blocked before headers and all twelve reservations are held.
  await cancellation(app,'slow',()=>large(reader));
  await stats('transferred',12,0,0);

  await holdUntil(15,'full');
  await stats('full',15,0,0);
  // Saturation should deny the same growth but still allow authorization,
  // analysis, cancellation, upload, persistence and tiny reads to finish.
  await cancellation(app,'body',()=>overload(editor));
  await check(app,reader,'GET','/pressure/exact',200,{text:'x'.repeat(1024)});
  await expectEmpty(call(app,'/pressure/larger','GET',{cookie:reader}),503);
  // An ASCII tail, then a four-byte scalar with multi-byte characters
  // straddling the nominal 256 / 512 byte segment boundaries.
  const documentBytes = [1018,1019,1024];
  for (const size of documentBytes) {
    const accounts = [[editor,'é'.repeat(509) + 'x'.repeat(size-1018)],
      [reader,'y' + 'ü'.repeat(506) + 'z'.repeat(size-1017) + '😀']];
    await Promise.all(accounts.map(async ([ticket,text])=>{
      assert.equal(Buffer.byteLength(text),size);
      const {tag} = await check(app,ticket,'POST',other,201,upload(text));
      await read(app,ticket,other,text,tag);
      await check(app,ticket,'DELETE',other,204,{headers:{'if-match':tag}});
    }));
    await stats('text'+size,15,0,rejected);
  }
  for (let wave=0; wave<3; wave++) {
    await Promise.all([
      overload(editor), overload(reader),
      check(app,editor,'GET',draft,200,{text:sample}),
      read(app,reader,draft,note,own.tag),
      check(app,null,'GET',draft,401), check(app,reader,'GET','/edit',403)
    ]);
  }
  assert.equal(rejected,8);
  await stats('contended',15,0,rejected);
  await request('release','POST');
  assert.deepEqual(await Promise.all(held),Array(15).fill(true));
  await large(editor);
  await check(app,reader,'GET','/pressure/larger',200,{text:'x'.repeat(1025)});
  await check(app,reader,'DELETE',draft,204,{headers:{'if-match':own.tag}});
  const budget = await stats('recovered',0,15,rejected);
  assert.ok(budget.peak > 15*MiB && budget.body >= 15*replyBytes);
  assert.ok(budget.scratch >= 15*786432);
  assert.ok(budget.snapshot >= replyBytes && budget.transfer >= 16*Math.ceil(replyBytes/3)+replyBytes);
  if (measureLarge) {
    // Time only after all holders have released, before the forced collection.
    const timings = [];
    for (let i=0; i<24; i++) timings.push((await large(i%2 ? reader : editor)).wallMs);
    await stats('timed',0,15,rejected);
    console.log(JSON.stringify({label:app.label, operation:'authenticated-transfer', uploadBytes,
      replyBytes, warm:timings.length, warmMs:measureLarge(timings)}));
  }
  await request('collect','POST');
  await stats('afterForcedGC',0,15,rejected);
  await diagnostics(app,1,rejected);

  // The text path must also honor the committed per-response limit when
  // no bulk reservations are held. One byte too many is a separate fault.
  const atLimit = () => check(app,editor,'GET','/pressure/limit',200,{text:'x'.repeat(replyBytes)});
  await atLimit();
  await expectEmpty(call(app,'/pressure/overflow','GET',{cookie:reader}),500);
  await atLimit();
  await stats('afterLimit',0,15,rejected);
  const scopes = await diagnostics(app,1,rejected+1);
  console.log(JSON.stringify({label:app.label, operation:'mixed-pressure', heldUploadBytes:held.length*uploadBytes,
    successfulReplyBytes:replyBytes, multipartUploads:6, documentBytes,
    directBytes:1024, deniedTextBytes:1025, contendedReads:6, upstreamAborts:2,
    empty503:rejected, textLimit:{bytes:replyBytes,statuses:[200,500,200]}, scopes, budget, memory}));
}
