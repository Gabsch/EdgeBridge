// The lab service here starts with the published index.js as its first module.
// There is no application wrapper, alternate factory call or diagnostic hook.
export default {
  async test(controller, env) {
    const scopes = new Set();
    async function run(key, wave) {
      const expected = 'origin/' + key + '/' + wave;
      const response = await env.LAB.fetch('https://test.invalid/api/io/' + key);
      const text = await response.text();
      if (response.status !== 200) throw Error(key + ' received HTTP ' + response.status);
      const data = JSON.parse(text);
      const id = Number(response.headers.get('X-Sample-Scope'));
      if (data.input !== key || data.output !== expected || data.scope !== id) {
        throw Error('Wrong payload for ' + expected + ': ' + text);
      }
      if (!Number.isSafeInteger(id) || id < 1 || scopes.has(id)) throw Error('Invalid scope ' + id);
      scopes.add(id);
    }
    const keys = Array.from({ length: 16 }, (_, i) => 'Burst' + i);
    for (const wave of [1, 2]) await Promise.all(keys.map(key => run(key, wave)));
    await run('Recovery', 1);
    if (scopes.size !== 33) throw Error('Missing responses');
    console.log('ISOLATION=' + JSON.stringify({
      outcome: 'pass', count: scopes.size, scopes: [...scopes], waves: [16, 16], recovery: true
    }));
  }
};
