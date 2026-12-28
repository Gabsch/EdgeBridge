import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDispatcher } from '../../src/EdgeBridge.Runtime.Mono/dispatch.mjs';
import { createFetchHost } from '../../src/EdgeBridge.Cloudflare/worker-host.mjs';

for (const mode of ['success','encoding failure','retirement']) {
  test('release the transfer once after ' + mode, async () => {
    const retired = mode === 'retirement';
    const trace = [];
    let owner;
    const dispatch = createDispatcher(async () => ({
      begin(id) {
        owner = id;
        const response = retired ? new Promise(() => {}) : Promise.resolve({
          version:1, status:200, headers:{},
          get body() { trace.push('encode'); return mode === 'success' ? 'YQ==' : '!'; }
        });
        return {response};
      },
      release(id, abandoned) {
        assert.equal(id, owner);
        assert.equal(abandoned, retired);
        trace.push('release');
      },
      cancel() {}
    }), {wait:() => new Promise(resolve => setTimeout(resolve, 1)), timeoutMs: retired ? 50 : 2000, graceMs:5});
    const host = createFetchHost(dispatch, () => undefined);
    const response = await host.fetch(new Request('https://probe.invalid/'), {}, {waitUntil() {}});
    assert.equal(response.status, retired ? 504 : mode === 'success' ? 200 : 500);
    assert.deepEqual(trace, retired ? ['release'] : ['encode','release']);
  });
}

test('failed lifetime registration still releases a later transfer', async () => {
  let released = 0;
  const host = createFetchHost(async ({retainTransfer}) => {
    await Promise.resolve();
    retainTransfer(() => released++);
    return {status:503};
  }, () => undefined);
  const response = await host.fetch(new Request('https://probe.invalid/'), {}, {
    waitUntil() { throw Error('lifetime registration failed'); }
  });
  assert.equal(response.status, 500);
  assert.equal(released, 1);
});
