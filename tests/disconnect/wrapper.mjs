// Test entry only. The original host receives the real Request, env and context.
import { env } from 'cloudflare:workers';
import { createWorker } from './index.js';

export default createWorker({
  timeoutMs: 12000,
  async prepare() {
    const response = await env.ORIGIN.fetch('https://origin.invalid/prepare');
    if (await response.text() !== 'release') throw Error('Unexpected startup gate response');
  },
  onEvent(event) {
    if ((event.type === 'run' && event.op === 'read') ||
        ['start', 'dispatch', 'cancel', 'finish', 'timeout', 'retire'].includes(event.type)) {
      console.log('DISCONNECT_EVENT=' + JSON.stringify(event));
    }
  }
});
