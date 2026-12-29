import assert from 'node:assert/strict';

// Only slots 0 through 8 plus the two holders enter the claimed application.
export function checkSplit(result,route,assembly) {
  assert.ok(route==='owner'||route==='other');
  const owner=route==='owner';
  const mask=0x1ff | (1<<11) | (1<<15);
  assert.deepEqual(result,{route,outcome:'INCONCLUSIVE',phase:'hold',reason:'split',isolates:2,
    ready:421,release:owner?200:421,intact:owner?2:0,expired:owner?0:2,active:0,live:0,
    abandoned:0,started:mask,completed:mask,disposed:mask,duplicates:0,assembly});
}
