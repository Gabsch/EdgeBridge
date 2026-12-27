import { collect } from './collect.mjs';
import corpus from './corpus.json';

export default {
  async test(controller, env) {
    const rows = await collect(corpus, (method, path) => env.LAB.fetch('https://sample.invalid' + path, { method }));
    for (const row of rows) console.log('SAMPLE_RESULT=' + JSON.stringify(row));
  }
};
