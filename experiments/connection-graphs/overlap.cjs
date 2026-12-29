'use strict';
const assert = require('node:assert/strict');
const {setTimeout: delay} = require('node:timers/promises');

// Keep both negotiations ahead of either first GET. A single global
// "first poll" bit cannot classify this schedule correctly.
module.exports = async function overlap(page,sample,mode,order) {
  const ids = await page.evaluate(async () => {
    let release;
    const both = new Promise(resolve => { release = resolve; });
    window.negotiated = () => {
      if (counts.negotiate === 2) release();
      return both;
    };
    window.polling = {A:0,B:0};
    window.pair = {A: makeHub('/probe?slot=A'), B: makeHub('/probe?slot=B')};
    await Promise.all([pair.A.start(),pair.B.start()]);
    if (!pair.A.connectionId || !pair.B.connectionId || pair.A.connectionId === pair.B.connectionId)
      throw Error('Expected two distinct connections');
    return {A: await pair.A.invoke('Check'), B: await pair.B.invoke('Check')};
  });
  assert.deepEqual(Object.values(ids).sort(),['1','2']);

  const samples = [];
  const captured = {observe:'AB',delete:'AB','first-a':'B','first-b':'A',first:'','stock-first':''}[mode];
  for (let stopped=0;stopped<=2;stopped++) {
    if (stopped) {
      await page.evaluate(async slot => {
        await pair[slot].stop();
        pair[slot] = null;
      }, order[stopped-1]);
      if (stopped === 1) {
        const sibling = order[1];
        assert.equal(await page.evaluate(slot => pair[slot].invoke('Check'),sibling),ids[sibling]);
      }
    }

    const open = 2 - stopped;
    const closed = order.slice(0,stopped);
    const stranded = [...closed].filter(slot => captured.includes(slot));
    let s;
    for (let attempt=0;attempt<20;attempt++) {
      await delay(50);
      s = await sample();
      if (s.active === open && s.owners === open && s.disposed === stopped && s.closed === stopped) break;
    }
    const pending = await page.evaluate(() => polling);
    assert.equal(s.starts,2);
    assert.equal(s.opened,2);
    assert.equal(s.closed,stopped);
    assert.equal(s.disposed,stopped);
    assert.equal(s.slots,open);
    assert.equal(s.active,open);
    assert.equal(s.owners,open);
    assert.equal(s.sentinel,0);
    assert.equal(s.stops,stopped-stranded.length);
    assert.equal(s.lateFirst,stranded.length);
    assert.equal(s.latePoll + s.lateSend + s.lateDelete,0);
    for (const slot of 'AB') {
      assert.equal(pending[slot],Number(!closed.includes(slot)));
      assert.equal(s['late'+slot],Number(stranded.includes(slot)));
      assert.equal(s['connection'+slot],Number(!closed.includes(slot) || stranded.includes(slot)));
      assert.equal(s['owner'+slot],Number(!closed.includes(slot) && captured.includes(slot)));
    }
    for (const name of ['connection','clone','provider','stamp','firstItem'])
      assert.equal(s[name],open+stranded.length);
    samples.push({...s,pendingA:pending.A,pendingB:pending.B});
  }
  const counts = await page.evaluate(() => counts);
  assert.equal(counts.negotiate,2);
  assert.equal(counts.deletes,2);
  assert(counts.polls >= 2);
  return {counts,samples};
};
