// Test-only shim. One reader per exchange. Preserve the SDK's own transport,
// admission, completion, disposal and scheduling logic.
import {cap} from './cases.mjs';
const block=32768;

function wrap(stream,mode,row) {
  const ordinary = mode==='default';
  const reader = ordinary ? stream.getReader() : stream.getReader({mode:'byob'});
  let reusable;
  let size=mode==='adaptive'?4096:block;
  return {
    async read() {
      row.reads++;
      row.inFlight++;
      try {
        let reply;
        if (ordinary) {
          reply=await reader.read();
        } else {
          // Probe one byte beyond the limit. The SDK will reject overflow.
          const n=Math.min(size,cap-row.pulled+1);
          if (!reusable || reusable.byteLength<size) {
            reusable=new ArrayBuffer(size);
            row.scratch++;
            row.assigned+=size;
          }
          const dest=new Uint8Array(reusable,0,n);
          reply=await (mode==='min4k' ? reader.readAtLeast(Math.min(4096,n),dest) : reader.read(dest));
          if (dest.byteLength===0) row.detached++;
          if (reply.value) reusable=reply.value.buffer;
        }
        if (reply.done) row.eof++;
        else {
          const n=reply.value.byteLength;
          if (!n) throw Error('empty read');
          row.maxChunk=Math.max(row.maxChunk,n);
          row.maxBacking=Math.max(row.maxBacking,reply.value.buffer.byteLength);
          row.pulled+=n;
          if (mode==='adaptive' && n===size) size=block;
        }
        return reply;
      } catch(e) { row.readErrors++; throw e; }
      finally { row.inFlight--; }
    },
    cancel() { row.cancels++; return reader.cancel(); },
    releaseLock() { reader.releaseLock(); row.unlocked++; }
  };
}

export function observe(binding,mode,row) {
  return {async fetch(req) {
    row.sends++;
    req.signal.addEventListener('abort',()=>{
      row.abort=!row.headers?'headers':row.inFlight?'read':'other';
    },{once:true});
    const reply=await binding.fetch(req);
    row.headers++;
    const length=reply.headers.get('content-length');
    row.length=length;
    // The SDK validates headers itself. This gate changes only the reader choice.
    const eligible=length!==null && /^\d+$/.test(length) && Number(length)>=block && Number(length)<=cap;
    const chosen=mode==='declared' ? (eligible?'byob':'default') : mode;
    row.reader=chosen;
    return {
      status:reply.status,headers:reply.headers,
      body:reply.body && {
        cancel(){return reply.body.cancel()},
        getReader(){row.locked++;return wrap(reply.body,chosen,row)}
      }
    };
  }};
}

export function stats(name) {
  return {name,length:null,reader:null,sends:0,headers:0,abort:null,locked:0,unlocked:0,reads:0,eof:0,
    inFlight:0,readErrors:0,cancels:0,pulled:0,maxChunk:0,maxBacking:0,scratch:0,assigned:0,detached:0};
}
