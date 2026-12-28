import app from './index.js';
import { initialize } from './provider.mjs';

// Each disposable test process has a single immutable deployment configuration.
let initialized = false;
export default {
  fetch(request, env, ctx) {
    if (!initialized) {
      try {
        initialize(env.TEST_RING);
        initialized = true;
      } catch {
        return new Response(null, { status: 503 });
      }
    }
    return app.fetch(request, env, ctx);
  }
};
