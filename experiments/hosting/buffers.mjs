import assert from 'node:assert/strict';

export async function buffers(send) {
  async function get(path) {
    const reply = await send(path);
    assert.equal(reply.status, 200, path);
    return reply.text;
  }
  async function stats() { return (await get('/stats')).split(' ').map(Number); }
  const MiB = 1024 * 1024;
  assert.deepEqual((await stats()).slice(0, 3), [0, 0, 0]);
  const held = Array.from({length:15}, (_, i) => get('/hold/' + (65 + i)));
  assert.equal(await get('/ready'), 'ready');
  assert.deepEqual((await stats()).slice(0, 3), [15, 0, 15 * MiB]);
  // One cohort holds the entire large allowance. Other requests must make
  // progress immediately, without forcing any of those owners to finish.
  for (let wave = 0; wave < 3; wave++) {
    await Promise.all(Array.from({length:16}, async (_, i) => {
      if (i % 2) return assert.equal(await get('/small'), 'small');
      const reply = await send('/excess');
      assert.equal(reply.status, 503);
      assert.equal(reply.text, '');
      assert.equal(reply.headers['x-partial'], undefined);
    }));
  }
  assert.equal(await get('/release'), 'released');
  assert.deepEqual(await Promise.all(held), Array.from('ABCDEFGHIJKLMNO'));
  assert.equal(await get('/large'), 'a'.repeat(262144));
  assert.equal(await get('/small'), 'small');
  const [active, completed, live, peak, rejected, abandoned, body, scratch, snapshot, transfer] = await stats();
  assert.deepEqual([active, completed, live, rejected, abandoned], [0, 15, 0, 24, 0]);
  assert.ok(peak > 15 * MiB && peak <= 16 * MiB);
  assert.ok(body >= 15 * 262144);
  assert.equal(scratch, 15 * 786432);
  assert.equal(snapshot, 262144);
  assert.equal(transfer, 16 * Math.ceil(262144 / 3) + 262144);
  return { completed, small:24, rejected, live, peak, abandoned, body, scratch, snapshot, transfer };
}
