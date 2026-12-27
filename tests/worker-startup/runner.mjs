const url = 'https://startup.invalid';
function check(condition, message) {
  if (!condition) throw Error(message);
}

export default {
  async test(controller, env) {
    const scenario = env.SCENARIO;
    const scopes = new Set(), ids = new Set(), waves = [];
    let offset = 0;
    async function wave(count, expected, attempts, boots) {
      const inputs = Array.from({ length: count }, (_, i) => 'Call' + waves.length + 'x' + i);
      await Promise.all(inputs.map(async input => {
        const response = await env.LAB.fetch(url + '/api/reverse/' + input);
        const text = await response.text();
        check(response.status === expected, input + ' returned HTTP ' + response.status);
        const header = response.headers.get('X-Sample-Scope');
        if (expected === 503) {
          check(header === null && text === '', 'Rejected request returned application data');
          return;
        }
        const id = Number(header);
        const data = JSON.parse(text);
        check(Number.isSafeInteger(id) && id > 0 && !scopes.has(id), 'Missing or reused scope');
        check(data.scope === id && data.input === input &&
          data.output === [...input].reverse().join('').toUpperCase(), 'Incorrect managed reply');
        scopes.add(id);
      }));

      const trace = await (await env.LAB.fetch(url + '/trace')).json();
      check(trace.attempts === attempts && trace.barriers.length === attempts &&
        trace.barriers.every(n => n === 8), 'Wrong preflight count or overlap');
      check(trace.acknowledgments.length === boots && trace.acknowledgments.every(n => n === 8),
        'Wrong managed host startup count or overlap');
      const events = trace.events.slice(offset);
      offset = trace.events.length;
      const owners = events.filter(e => e.type === 'start').map(e => e.id);
      check(owners.length === count && events.every(e => owners.includes(e.id)), 'Missing invocation');
      const sequence = expected === 503 ? 'start,finish' : 'start,dispatch,finish';
      for (const id of owners) {
        check(id && !ids.has(id), 'Reused invocation');
        ids.add(id);
        check(events.filter(e => e.id === id).map(e => e.type).join() === sequence,
          'Unexpected lifecycle for ' + id);
      }
      const last = events.at(-1);
      check(['active', 'managed', 'queued', 'running'].every(field => last[field] === 0),
        'Outstanding work after startup wave');
      waves.push({ count, status: expected, attempts, boots });
    }

    const retry = scenario === 'transient' || scenario === 'persistent';
    const ready = scenario === 'success' || scenario === 'transient';
    await wave(8, scenario === 'success' ? 200 : 503, 1, retry ? 0 : 1);
    if (retry) await wave(8, ready ? 200 : 503, 2, ready ? 1 : 0);
    // Probe the same isolate after recovery or terminal failure.
    await wave(1, ready ? 200 : 503, retry ? 2 : 1, scenario === 'persistent' ? 0 : 1);
    console.log('WORKER_STARTUP=' + JSON.stringify({ scenario, waves, scopes: [...scopes] }));
  }
};
