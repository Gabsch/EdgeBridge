import app from './index.js';
import { gzipSync } from 'node:zlib';

// Only the harness selects a provider, before startup. A synchronous
// MemoryView borrows the writer's storage for the duration of one call.
const compress = bytes => gzipSync(bytes,{level:6});
Object.defineProperty(globalThis,'archiveCheck',{value:Object.freeze({
  selected:()=>IMPLEMENTATION,
  compress,
  into(bytes,destination) {
    const result = compress(bytes);
    if (result.length > destination.length) throw Error('Reservation exhausted');
    // Mono requires the exact Uint8Array constructor, not a Buffer subclass.
    destination.set(new Uint8Array(result.buffer, result.byteOffset, result.byteLength));
    return result.length;
  }
})});
export default app;
