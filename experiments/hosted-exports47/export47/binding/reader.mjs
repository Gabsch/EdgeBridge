// Final-window control. Switch back to the provider's default reader before a
// partial last window. Keep this experiment distinct from timed declared-only BYOB.
import {observe as base,stats as counters} from './ordinary.mjs';
export const stats=name=>({...counters(name),tailReads:0,tailBytes:0,tailSwitches:0,tailErrors:0});
export function observe(binding,mode,row){
  return {async fetch(request) {
    let source;
    const wrapped={async fetch(req){
      const res=await binding.fetch(req);
      source=res.body;
      return res;
    }};
    const response=await base(wrapped,mode,row).fetch(request);
    if(row.reader!=='byob'||!source) return response;
    const begin=response.body.getReader;
    response.body.getReader=()=>{
      const initial=begin();
      let tail;
      return {
        async read(){
          const left=Number(row.length)-row.pulled;
          if (!tail && left<32768) {
            // Previous read has already been consumed and no read is pending.
            initial.releaseLock();
            tail=source.getReader();
            row.tailSwitches++;
            row.locked++;
          }
          if(!tail) return initial.read();
          row.tailReads++; row.reads++; row.inFlight++;
          try {
            const reply=await tail.read();
            if(reply.done) row.eof++;
            else {
              const n=reply.value.byteLength;
              row.pulled+=n;
              row.tailBytes+=n;
              row.maxChunk=Math.max(row.maxChunk,n);
              row.maxBacking=Math.max(row.maxBacking,reply.value.buffer.byteLength);
            }
            return reply;
          } catch(e) {row.tailErrors++;row.readErrors++;throw e}
          finally {row.inFlight--}
        },
        cancel(){if(!tail) return initial.cancel(); row.cancels++;return tail.cancel()},
        releaseLock(){if(!tail) return initial.releaseLock();tail.releaseLock();row.unlocked++}
      };
    };
    return response;
  }};
}
