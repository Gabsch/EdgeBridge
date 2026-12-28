function check(value, message) {
  if (!value) throw Error(message);
}
const url = 'https://test.invalid';
export default {
  async test(controller, env) {
    const scopes = new Set();
    const pairs = [];
    const snapshots = async () => (await env.LAB.fetch(url + '/trace')).json();
    const requests = [];
    let count = 0;

    async function call(key, status = 200, order = 1) {
      const path = key === null ? '/api/completion-fault' : '/api/io/' + key;
      count++;
      requests.push(path);
      const res = await env.LAB.fetch(url + path);
      const text = await res.text();
      if (res.status === 504 && env.SCHEDULER === 'public') {
        check(text === '', 'Unexpected timeout payload');
        return false;
      }
      check(res.status === status, path + ' HTTP ' + res.status + ' ' + text.slice(0, 100));
      // A completion exception may discard the entire response, including headers.
      if (key === null) return true;
      const scope = Number(res.headers.get('X-Sample-Scope'));
      check(Number.isSafeInteger(scope) && scope > 0 && !scopes.has(scope), 'Invalid or reused scope: ' + key);
      scopes.add(scope);
      if (status === 200) {
        const data = JSON.parse(text);
        check(data.input === key && data.output === 'origin/' + key + '/' + order, 'Crossed payload: ' + text);
        check(data.scope === scope, 'Mismatched middleware scope: ' + key);
      }
      return true;
    }

    async function barrier(op, key) {
      const reply = await env.ORIGIN.fetch(url + '/' + op + '/' + key);
      check(reply.ok, op + ' failed: ' + await reply.text());
    }

    async function compare() {
      if (!await call('Warm')) return false;
      for (const [a, b, status] of [['SlowA', 'FastB', 200], ['Twin', 'Twin', 200], ['FaultA', 'NormalB', 502]]) {
        const offset = (await snapshots()).trace.length;
        let done = false;
        const first = call(a, status).finally(() => { done = true; });
        const arrived = await Promise.race([barrier('ready', a).then(() => true), first.then(() => false)]);
        if (!arrived) {
          if (!await first) return false;
          throw Error('A returned before the origin barrier');
        }
        let second;
        try {
          second = await call(b, 200, a === b ? 2 : 1);
          check(!done, 'A must stay suspended until B completes');
        } finally {
          await barrier('release', a);
        }
        if (!await first || !second) return false;
        const events = (await snapshots()).trace.slice(offset);
        const starts = events.filter(e => e.type === 'start');
        const finishes = events.filter(e => e.type === 'finish');
        check(starts.length === 2 && finishes.length === 2, 'Expected exactly two invocations');
        const [left, right] = starts.map(e => e.id);
        check(left !== right && finishes[0].id === right && finishes[1].id === left, 'Wrong completion order');
        const read = events.find(e => e.type === 'enqueue' && e.id === right && e.op === 'read');
        check(read, 'Missing B read');
        check(events.some(e => e.type === 'run' && e.id === right && e.op === 'read'), 'B did not execute its own read');
        if (env.SCHEDULER === 'owner') check(read.pump === right, 'B did not advance its own read: ' + JSON.stringify(read));
        if (env.SCHEDULER === 'mono') check(read.pump === left, 'A did not pump B: ' + JSON.stringify(read));
        pairs.push({ a, b, status, bReadEnqueuedUnderA: read.pump === left, bReadEnqueuedUnderB: read.pump === right });
        if (!await call('Recover' + a)) return false;
      }
      return await call(null, 500) && await call('AfterCompletion');
    }

    const complete = await compare();
    const { trace, pumps, denied, live, blocked, legacyDriver } = await snapshots();
    check(legacyDriver === (env.SCHEDULER !== 'owner'), 'Unexpected application driver');
    check(env.SCHEDULER === 'mono' || denied === 0, 'Unexpected scheduling intervention');
    const starts = trace.filter(e => e.type === 'start');
    const finishes = trace.filter(e => e.type === 'finish');
    const timings = trace.filter(e => e.type === 'timeout');
    const dispatched = trace.filter(e => e.type === 'dispatch');
    const retired = trace.some(e => e.type === 'retire');
    const last = finishes.at(-1);
    check(starts.length === count && starts.every(e => typeof e.id === 'string' && e.id.length > 0),
      'Missing request identity');
    check(dispatched.length === count && starts.every(e => dispatched.some(s => s.id === e.id)),
      'Startup failed before the scheduler test');
    check(new Set(starts.map(e => e.id)).size === count, 'Reused invocation ID');
    if (env.SCHEDULER === 'public') {
      check(pumps === 0, 'Public mode called the internal pump');
      const reads = trace.filter(e => e.type === 'enqueue' && e.op === 'read');
      check(reads.every(e => e.pump === null), 'Public read attributed to a manual pump');
    }
    if (complete) {
      check(count === 12 && scopes.size === 11 && !retired && timings.length === 0, 'Unexpected success totals');
      check(finishes.length === count && starts.every(e => finishes.some(f => f.id === e.id)), 'Missing finish event');
      // Ten normal calls execute open + read. The fault stops after open;
      // the completion-fault endpoint issues no service operations.
      for (const type of ['enqueue', 'run']) {
        const operations = trace.filter(e => e.type === type);
        check(operations.filter(e => e.op === 'open').length === 11, 'Expected 11 open events: ' + type);
        check(operations.filter(e => e.op === 'read').length === 10, 'Expected 10 read events: ' + type);
      }
      check(live === 0 && blocked === 0, 'Lost invocation');
      for (const field of ['active', 'queued', 'running', 'managed']) {
        check(last[field] === 0, 'Unreleased ' + field + ': ' + JSON.stringify(last));
      }
    } else {
      check(env.SCHEDULER === 'public' && timings.length > 0, 'Unattributed timeout');
      if (retired) {
        const retry = await env.LAB.fetch(url + '/api/io/AfterRetire');
        check(retry.status === 503, 'Retired instance accepted new work');
        await retry.text();
      }
    }
    const timeoutsAt = timings.map(({ id }) => ({
      path: requests[starts.findIndex(event => event.id === id)],
      trace: trace.filter(event => event.id === id).map(e => e.op ? e.type + '/' + e.op : e.type)
    }));
    if (env.SCHEDULER === 'public' && !complete) {
      const entries = await (await env.ORIGIN.fetch(url + '/counts')).json();
      check(retired && timings.length === 1, 'Expected exactly one public stall and retirement');
      checkPublicStall({ requests, trace, entries, scopes, live, blocked });
    }
    const { active, queued, running, managed } = last;
    console.log('ISOLATION=' + JSON.stringify({
      outcome: complete ? 'pass' : 'timeout', count, pairs, pumps, denied, legacyDriver, retired,
      scopes: [...scopes], timeouts: timings.length, timeoutsAt, final: { active, queued, running, managed }
    }));
  }
};

// The unpumped legacy export can lose a wake after any drained request.
// Require the entire prior history and the precise pre-I/O retirement.
export function checkPublicStall({ requests, trace, entries, scopes, live, blocked }) {
  const starts = trace.filter(e => e.type === 'start');
  const previous = requests.slice(0, -1);
  check(previous[0] === '/api/io/Warm' && starts.length === requests.length, 'Missing completed warm-up');
  check(scopes.size === previous.filter(p => p !== '/api/completion-fault').length,
    'Missing prior scope');
  const expected = new Map();
  for (const [i, path] of requests.entries()) {
    const id = starts[i].id;
    const steps = trace.filter(e => e.id === id).map(e => e.op ? e.type + '/' + e.op : e.type);
    if (i === previous.length) {
      check(steps.join() === 'start,dispatch,timeout,retire,finish', 'Unexpected stall stage: ' + steps);
      continue;
    }
    const operations = ['start', 'dispatch'];
    if (path !== '/api/completion-fault') {
      const key = path.slice('/api/io/'.length);
      expected.set(key, (expected.get(key) ?? 0) + 1);
      operations.push('enqueue/open', 'run/open');
      if (key !== 'FaultA') operations.push('enqueue/read', 'run/read');
    }
    operations.push('finish');
    check(steps.join() === operations.join(), 'Unexpected prior operations for ' + path);
  }
  check(Object.keys(entries).length === expected.size &&
    [...expected].every(([key, n]) => entries[key] === n), 'Unexpected origin progress');
  const drained = trace.at(-6);
  check(drained?.type === 'finish' && drained.active === 0 && drained.queued === 0 &&
    drained.running === 0 && drained.managed === 0, 'Previous work still pending');
  const final = trace.slice(-5);
  check(final.every((e, i) => e.id === starts.at(-1).id && e.active === (i < 4 ? 1 : 0) &&
    e.queued === 0 && e.running === 0), 'Stall was not isolated');
  check(live === 0 && blocked === 0 && final.at(-1).managed === 1,
    'Unexpected disposition after public timeout');
}
