function assert(ok, message) { if (!ok) throw Error(message); }
export default {
  async test(controller, env) {
    const scopes = new Map();
    async function check(key, status = 200) {
      const res = await env.LAB.fetch('https://lab.invalid/api/probe/' + key);
      const text = await res.text();
      assert(res.status === status, key + ' HTTP ' + res.status + ' ' + text);
      if (status !== 200) return;
      const data = JSON.parse(text);
      assert(data.input === key && data.output === '7' + [...key].reverse().join('').toUpperCase(), key + ' crossed payload');
      assert(Number.isInteger(data.scope) && ![...scopes.values()].includes(data.scope), key + ' shared scope');
      assert(res.headers.get('X-Probe-Scope') === String(data.scope), key + ' mismatched middleware scope');
      assert(res.headers.get('X-Probe-Disposals') === '1', key + ' disposal count');
      scopes.set(key, data.scope);
    }
    async function barrier(op, key) {
      const res = await env.ORIGIN.fetch('https://fixture.invalid/' + op + '/' + key);
      assert(res.ok && await res.text() === 'ok', key + ' barrier failure');
    }
    for (const [prefix, status] of [['Success', 200], ['Fault', 500], ['Cancel', 500]]) {
      const a = prefix + 'A';
      let finished = false;
      const first = check(a, status).then(() => { finished = true; });
      await barrier('ready', a);
      await check(prefix + 'B');
      assert(!finished, 'A must still be waiting while B finishes');
      await barrier('release', a);
      await first;
      await check(prefix + 'Recovery');
      console.log(prefix + ': A suspended, B completed, A returned ' + status + ', recovery OK');
    }
    assert(scopes.size === 7, 'Unexpected number of successful requests');
    const obs = await (await env.LAB.fetch('https://lab.invalid/observations')).json();
    assert(obs.pending.length === 0, 'Unconsumed streams: ' + obs.pending);
    assert(obs.faults.join() === 'FaultA:503', 'Missing origin fault');
    assert(obs.canceled.length === 1 && obs.canceled[0] === 'AbortError', 'Unexpected abort outcome: ' + obs.canceled);
    if (env.KIND === 'managed') {
      assert(obs.resumedBy === 'SuccessA', 'Did not reproduce the cross-request resumption');
      const expected = [...scopes.keys(), 'FaultA', 'CancelA'].sort().join();
      assert(obs.disposed.map(d => d.key).sort().join() === expected, 'Missing or duplicate disposals');
      assert(new Set(obs.disposed.map(d => d.id)).size === 9, 'Repeated scope ID');
      for (const {key, id} of obs.disposed) {
        if (scopes.has(key)) assert(scopes.get(key) === id, 'Wrong disposed scope: ' + key);
      }
      console.log('Second managed interop completed. All 9 scopes disposed once, including fault and abort.');
    }
  }
};
